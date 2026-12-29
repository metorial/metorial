import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { AmplitudeClient, resolveAmplitudeConfig } from '../lib/client';
import { amplitudeServiceError } from '../lib/errors';
import { spec } from '../spec';

const region = z.enum(['US', 'EU']);
const cohortId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const projectId = z.string().regex(/^[1-9]\d{0,19}$/);
const header = 'x-amplitude-webhook-secret';
const settings = z.object({
  region: region.describe('Data residency of the Amplitude project.'),
  projectId: projectId.describe('Project ID from Amplitude project settings.'),
  cohortId: cohortId.describe('Amplitude cohort ID. Use Manage Cohorts to find it.'),
  secret: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,128}$/)
    .describe(
      'A unique random webhook secret (32–128 letters, digits, hyphens or underscores).'
    )
});
// https://amplitude.com/docs/data/destination-catalog/cohort-webhooks#template-reference
const delivery = z.object({
  cohort_id: cohortId,
  cohort_name: z.string(),
  in_cohort: z.boolean(),
  computed_time: z.string().regex(/^\d{1,12}$/),
  message_id: z.string().min(1).max(256),
  // Anonymous members have no user ID; the default payload documents no other identifier.
  users: z.array(z.object({ user_id: z.string().nullish() }))
});
const output = z.object({
  region,
  projectId,
  cohortId,
  cohortName: z.string(),
  inCohort: z.boolean(),
  computedAtEpochSeconds: z.number(),
  messageId: z.string(),
  userIds: z.array(z.string())
});
const matcher = (region: string, projectId: string, cohortId: string) => ({
  region,
  projectId,
  cohortId
});
const eventId = (value: z.infer<typeof output>) =>
  `amplitude:${JSON.stringify([value.region, value.projectId, value.cohortId, value.inCohort, value.messageId])}`;
const cohortList = z.object({
  cohorts: z.array(z.object({ appId: z.int().positive(), id: cohortId }))
});

export const cohortMembership = triggerGroup(spec, {
  key: 'cohort_membership',
  name: 'Cohort Membership',
  description: 'Receive membership batches from an Amplitude cohort webhook sync.',
  eventSchema: output
})
  .routingMatchers(async ctx => {
    if (!ctx.auth.apiKey || !ctx.auth.secretKey) return [];
    const config = resolveAmplitudeConfig(ctx);
    const parsed = cohortList.safeParse(await new AmplitudeClient(config).listCohorts());
    if (!parsed.success)
      throw amplitudeServiceError('Amplitude returned invalid cohort identities.');
    return parsed.data.cohorts.map(cohort =>
      matcher(config.region, String(cohort.appId), cohort.id)
    );
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: settings,
      fullConfigSchema: settings,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Create one webhook registration linked to the project API key and secret connection. Both membership triggers use it. Enter its region, project ID, one cohort ID, and a unique random webhook secret. Save setup and wait until the linked registration is active before saving or testing an Amplitude destination.',
          `2. In Amplitude Data → Catalog → Destinations, select the Cohorts webhook. Set its URL to \`${ctx.input.webhookUrl}\` and add a header named \`${header}\` with that secret. Keep the default cohort payload and use this destination only for the selected cohort.`,
          '3. In that cohort, click Sync → Webhook, select the destination, and choose a cadence. Confirm the first batch receives HTTP 200 within Amplitude’s 1–2 second limit, including network latency. Late acknowledgements can cause retries and duplicates.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const parsed = settings.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!parsed.success)
          throw amplitudeServiceError(
            'Enter the Amplitude region, project ID, cohort ID, and a unique valid webhook secret.'
          );
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `amplitude_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = settings.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { allow: 'POST' });
      // The service sends a configured header, not a signed body or timestamp.
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get(header)))
        return reject('credentials_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(raw);
      if (!parsed.success) return reject('payload_invalid', 400);
      const value = parsed.data;
      if (value.cohort_id !== saved.data.cohortId) return reject('identity_invalid', 403);
      const response = { status: 200, body: '' };
      const userIds = value.users.flatMap(user => (user.user_id ? [user.user_id] : []));
      if (userIds.length < value.users.length) ctx.warn('amplitude_webhook_users_without_id');
      if (!userIds.length) return { response, events: [] };
      const payload = {
        region: saved.data.region,
        projectId: saved.data.projectId,
        cohortId: value.cohort_id,
        cohortName: value.cohort_name,
        inCohort: value.in_cohort,
        computedAtEpochSeconds: Number(value.computed_time),
        messageId: value.message_id,
        userIds
      };
      return {
        response,
        events: [
          {
            payload,
            idempotencyKey: eventId(payload),
            matchers: [matcher(payload.region, payload.projectId, payload.cohortId)]
          }
        ]
      };
    }
  })
  .build();

const membershipTrigger = (inCohort: boolean) => {
  const kind = inCohort ? 'included' : 'excluded';
  const input = output.extend({ inCohort: z.literal(inCohort) });
  return SlateTrigger.create(spec, {
    key: `cohort_users_${kind}`,
    name: inCohort ? 'Cohort Users Included' : 'Cohort Users Excluded',
    description: 'Receive a batch of user IDs reported by an Amplitude cohort sync.'
  })
    .authMethods(['api_key_secret'])
    .triggerGroup(cohortMembership)
    .input(input)
    .output(output)
    .eventAttributes(['projectId', 'cohortId'])
    .matches(value => input.safeParse(value).success)
    .map(async ctx => ({
      type: `cohort.users.${kind}`,
      id: eventId(ctx.input),
      output: ctx.input
    }))
    .build();
};

export const cohortUsersIncluded = membershipTrigger(true);
export const cohortUsersExcluded = membershipTrigger(false);
