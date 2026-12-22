import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const kind = z.enum(['vdc', 'rdc', 'visual']);
const registration = z.object({
  eventFamily: kind.describe('The event family selected in the Sauce Labs webhook.'),
  owner: z
    .string()
    .trim()
    .min(1)
    .describe(
      'Job owner username, or the user ID from Get Current User for a Visual webhook.'
    ),
  securityToken: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe('Security token from this webhook configuration.')
});
const id = z.string().min(1);
const job = z.object({
  data_type: z.enum(['vdc', 'rdc']),
  id,
  owner: id,
  owner_id: id.nullish(),
  org_id: id.nullish(),
  team_id: id.nullish(),
  creation_time: z.iso.datetime({ offset: true }),
  modification_time: z.iso.datetime({ offset: true }),
  status: z.enum(['COMPLETE', 'PASSED', 'FAILED', 'ERRORED']),
  passed: z.union([z.boolean(), z.literal(0), z.literal(1)]).nullish(),
  name: z.string().nullish(),
  duration_sec: z.number().int().nonnegative().nullish(),
  build: z.string().nullish(),
  error: z.string().nullish(),
  tags: z.array(z.string()).nullish()
});
const visual = z.object({
  build_id: id,
  user_id: id,
  org_id: id,
  team_id: z.array(id),
  build_name: z.string(),
  build_url: z.string(),
  data_center: id,
  status: z.enum([
    'APPROVED',
    'EMPTY',
    'EQUAL',
    'ERRORED',
    'QUEUED',
    'REJECTED',
    'UNAPPROVED'
  ]),
  branch: z.string().nullish(),
  project: z.string().nullish(),
  summary: z.record(z.string(), z.number().int().nonnegative())
});
const event = z.object({
  eventFamily: kind,
  id,
  resourceId: id,
  owner: id,
  status: id,
  payload: z.union([job, visual])
});
const accountMatcher = (username: string) => ({ username });
const userMatcher = (userId: string) => ({ userId });

export const resultEvents = triggerGroup(spec, {
  key: 'result_events',
  name: 'Sauce Labs Results',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a Sauce Labs connection for the user or service account whose events you want to receive.',
          'In Account Integrations → Webhooks, add a configuration for that specific user. Choose Virtual Device Automation or Real Device Automation (All tests or Failed tests only), or Visual Testing | Build completed.',
          'Create it with a temporary HTTPS URL on a domain you control so you can copy its webhook security token. Do not send test results to a third party.',
          'Enter the selected event family, owner’s username (device jobs) or user ID from Get Current User (Visual), and the security token. Finish setup before using or testing the receive URL.',
          `Edit the same configuration to use \`${ctx.input.webhookUrl}\`. If Sauce Labs changes the security token, update the registration before sending results. Remove the configuration in Sauce Labs when you no longer want these results.`
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter the Sauce Labs event family, owner and webhook security token.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (code: string, status: number, body: string) => {
        const reason = `saucelabs_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: body });
        else ctx.info({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500, 'Invalid registration.');
      if (request.method !== 'POST') return skip('method_invalid', 405, 'POST required.');
      const signature = request.headers.get('saucelabs-sign');
      if (!signature || !/^[a-f0-9]{64}$/i.test(signature))
        return skip('signature_invalid', 401, 'Invalid Sauce Labs signature.');
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400, 'Could not read the body.');
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.securityToken,
          payload: raw,
          signature: signature.toLowerCase(),
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401, 'Invalid Sauce Labs signature.');
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400, 'Invalid JSON body.');
      }
      const shape = z
        .object({ data_type: z.string().optional(), build_id: z.string().optional() })
        .safeParse(body);
      if (!shape.success) return skip('payload_invalid', 400, 'Invalid Sauce Labs result.');
      const family = shape.data.data_type ?? (shape.data.build_id ? 'visual' : undefined);
      if (!kind.safeParse(family).success)
        return skip('event_unsupported', 200, 'Unsupported result.');
      if (family !== saved.data.eventFamily)
        return skip('family_mismatch', 403, 'Wrong Sauce Labs event family.');
      const response = { status: 200, body: '' };
      if (family === 'visual') {
        const parsed = visual.safeParse(body);
        if (!parsed.success)
          return skip('payload_invalid', 400, 'Invalid Sauce Visual build.');
        const value = parsed.data;
        if (value.user_id !== saved.data.owner)
          return skip('owner_mismatch', 403, 'Wrong Sauce Labs owner.');
        const key = `visual:${value.build_id}`;
        const payload = {
          eventFamily: family,
          id: key,
          resourceId: value.build_id,
          owner: value.user_id,
          status: value.status,
          payload: value
        };
        return {
          events: [{ payload, idempotencyKey: key, matchers: [userMatcher(value.user_id)] }],
          response
        };
      }
      const parsed = job.safeParse(body);
      if (!parsed.success) return skip('payload_invalid', 400, 'Invalid Sauce Labs job.');
      const value = parsed.data;
      if (value.owner !== saved.data.owner)
        return skip('owner_mismatch', 403, 'Wrong Sauce Labs owner.');
      // Sauce Labs documents no signed delivery timestamp. Job modification time
      // is an event version, not a delivery timestamp.
      const key = `${value.data_type}:${value.id}:${value.modification_time}:${value.status}:${value.duration_sec ?? ''}`;
      const payload = {
        eventFamily: value.data_type,
        id: key,
        resourceId: value.id,
        owner: value.owner,
        status: value.status,
        payload: value
      };
      return {
        events: [{ payload, idempotencyKey: key, matchers: [accountMatcher(value.owner)] }],
        response
      };
    }
  })
  .routingMatchers(async ctx => {
    const username = ctx.auth.username;
    const device = accountMatcher(username);
    try {
      const userId = (await createClient(ctx).getCurrentUser(true))?.id;
      return typeof userId === 'string' && userId.trim() && userId !== username
        ? [device, userMatcher(userId)]
        : [device];
    } catch (error) {
      // Service accounts may not be able to use the Accounts API. Device
      // deliveries match the connected username; only Visual needs the user ID.
      const status = getUpstreamErrorStatus(error);
      if (status === 401 || status === 403 || status === 404) return [device];
      throw error;
    }
  })
  .build();

const result = (family: z.infer<typeof kind>, key: string, name: string, type: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(resultEvents)
    .input(event)
    .output(event)
    .eventAttributes(['resourceId', 'owner', 'status', 'eventFamily'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      if (!parsed.success || parsed.data.eventFamily !== family) return false;
      const details = parsed.data.payload;
      return family === 'visual'
        ? 'build_id' in details
        : 'data_type' in details && details.data_type === family;
    })
    .map(async ctx => ({ type, id: ctx.input.id, output: ctx.input }))
    .build();

export const virtualJobResult = result(
  'vdc',
  'virtual_job_result',
  'Virtual Device Job Result',
  'virtual_job.result'
);
export const realJobResult = result(
  'rdc',
  'real_job_result',
  'Real Device Job Result',
  'real_job.result'
);
export const visualBuildCompleted = result(
  'visual',
  'visual_build_completed',
  'Visual Build Completed',
  'visual_build.completed'
);
