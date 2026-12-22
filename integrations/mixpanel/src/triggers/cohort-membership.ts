import { Buffer } from 'node:buffer';
import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { mixpanelServiceError } from '../lib/errors';
import { createClientFromContext, requireServiceAccount } from '../lib/helpers';
import { spec } from '../spec';

const numericId = z.string().regex(/^[1-9]\d{0,19}$/);
const providerId = z.union([numericId, z.int().positive()]).transform(String);
const settings = z.object({
  projectId: numericId.describe('Mixpanel project ID, matching the connected project.'),
  cohortId: numericId.describe('ID of the cohort to sync. Use List Cohorts to find it.'),
  password: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{32,128}$/)
    .describe(
      'A unique random webhook password (32–128 letters, digits, hyphens or underscores).'
    )
});
const delta = z.enum(['add_members', 'remove_members']);
// https://docs.mixpanel.com/docs/cohort-sync/webhooks#webhook-format
const delivery = z.object({
  action: delta.or(z.literal('members')),
  parameters: z.object({
    mixpanel_project_id: providerId,
    mixpanel_cohort_id: providerId,
    mixpanel_cohort_name: z.string(),
    mixpanel_session_id: z.string().min(1).max(128),
    page_info: z.object({ total_pages: z.int().positive(), page_count: z.int().positive() }),
    members: z.array(z.unknown())
  })
});
const receivedAction = delivery.pick({ action: true });
const members = z.array(z.object({ mixpanel_distinct_id: z.string().min(1) }));
const output = z.object({
  projectId: numericId,
  cohortId: numericId,
  cohortName: z.string(),
  syncId: z.string(),
  page: z.int().positive(),
  totalPages: z.int().positive(),
  distinctIds: z.array(z.string())
});
const event = output.extend({ action: delta });
const matcher = (projectId: string) => ({ projectId });
const eventId = (value: z.infer<typeof event>) =>
  `mixpanel:${JSON.stringify([value.projectId, value.cohortId, value.syncId, value.action, value.page])}`;

export const cohortMembership = triggerGroup(spec, {
  key: 'cohort_membership',
  name: 'Cohort Membership',
  description: 'Receive incremental changes from a recurring Mixpanel cohort sync.',
  eventSchema: event
})
  .routingMatchers(async ctx => {
    if (!ctx.auth.serviceAccountUsername || !ctx.auth.serviceAccountSecret) return [];
    requireServiceAccount(ctx);
    const projectId = numericId.safeParse(ctx.config.projectId);
    if (!projectId.success) throw mixpanelServiceError('Set a valid Mixpanel project ID.');
    // Proves project access. Cohorts are not matched here: ones created later would be lost.
    await createClientFromContext(ctx).listCohorts();
    return [matcher(projectId.data)];
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: settings,
      fullConfigSchema: settings,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Create one webhook registration linked to the connection for this Mixpanel project. Both membership triggers use it. Enter the project ID, one cohort ID, and a unique random password. Save setup and wait until the linked registration is active before saving or testing a Mixpanel destination.',
          `2. In Mixpanel Data → Destinations, create a Webhook destination with URL \`${ctx.input.webhookUrl}\`. Enable Basic Authentication with username \`mixpanel\` and that password. Use this destination only for the selected cohort.`,
          '3. Open its Syncs tab and schedule a recurring sync. Confirm the first delivery is acknowledged before relying on later changes: Mixpanel syncs every 30 minutes and may pause or retry failed batches.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const parsed = settings.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!parsed.success)
          throw mixpanelServiceError(
            'Enter the project ID, cohort ID, and a unique valid webhook password.'
          );
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `mixpanel_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = settings.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { allow: 'POST' });
      // Mixpanel offers HTTP Basic authentication, not a signed body or timestamp.
      const credential = Buffer.from(`mixpanel:${saved.data.password}`).toString('base64');
      const supplied = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(
        request.headers.get('authorization') ?? ''
      )?.[1];
      if (!timingSafeStringEqual(credential, supplied))
        return reject('credentials_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const received = receivedAction.safeParse(raw);
      if (!received.success) return reject('action_invalid', 400);
      const { action } = received.data;
      const headers = { 'content-type': 'application/json' };
      // This is a provider protocol response, not a skipped delivery: Mixpanel needs the
      // actual status and body to reject the sync instead of advancing its snapshot.
      // https://docs.mixpanel.com/docs/cohort-sync/webhooks#expected-response-format
      const failSync = (reason: string, status: number, message: string) => {
        ctx.warn(`mixpanel_webhook_${reason}`);
        return {
          events: [],
          response: {
            status,
            headers,
            body: JSON.stringify({
              action,
              status: 'failure',
              error: { code: status, message }
            })
          }
        };
      };
      const parsed = delivery.safeParse(raw);
      if (!parsed.success)
        return failSync('payload_invalid', 400, 'Invalid cohort sync payload.');
      const { parameters: p } = parsed.data;
      if (
        p.mixpanel_project_id !== saved.data.projectId ||
        p.mixpanel_cohort_id !== saved.data.cohortId
      )
        return failSync(
          'identity_invalid',
          403,
          'The project or cohort does not match this webhook.'
        );
      if (p.page_info.page_count > p.page_info.total_pages)
        return failSync('page_invalid', 400, 'The page number exceeds the total page count.');
      if (action !== 'members' && p.members.length > 1000)
        return failSync(
          'members_invalid',
          400,
          'A change page may contain at most 1,000 members.'
        );
      const batch = members.safeParse(p.members);
      if (!batch.success)
        return failSync(
          'members_invalid',
          400,
          'Each member must provide a Mixpanel distinct ID.'
        );
      const response = {
        status: 200,
        headers,
        body: JSON.stringify({ action, status: 'success' })
      };
      // Full refresh pages and empty diffs must be acknowledged without inventing changes.
      if (action === 'members' || !batch.data.length) return { response, events: [] };
      const payload = {
        action,
        projectId: p.mixpanel_project_id,
        cohortId: p.mixpanel_cohort_id,
        cohortName: p.mixpanel_cohort_name,
        syncId: p.mixpanel_session_id,
        page: p.page_info.page_count,
        totalPages: p.page_info.total_pages,
        distinctIds: batch.data.map(member => member.mixpanel_distinct_id)
      };
      return {
        response,
        events: [
          {
            payload,
            idempotencyKey: eventId(payload),
            matchers: [matcher(payload.projectId)]
          }
        ]
      };
    }
  })
  .build();

const membershipTrigger = (action: z.infer<typeof delta>, kind: 'added' | 'removed') => {
  const input = event.extend({ action: z.literal(action) });
  return SlateTrigger.create(spec, {
    key: `cohort_members_${kind}`,
    name: action === 'add_members' ? 'Cohort Members Added' : 'Cohort Members Removed',
    description: 'Receive one page of changes reported by a Mixpanel cohort sync.'
  })
    .triggerGroup(cohortMembership)
    .input(input)
    .output(output)
    .eventAttributes(['projectId', 'cohortId'])
    .matches(value => input.safeParse(value).success)
    .map(async ctx => ({
      type: `cohort.members.${kind}`,
      id: eventId(ctx.input),
      output: output.parse(ctx.input)
    }))
    .build();
};

export const cohortMembersAdded = membershipTrigger('add_members', 'added');
export const cohortMembersRemoved = membershipTrigger('remove_members', 'removed');
