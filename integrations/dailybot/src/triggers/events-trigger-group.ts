import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { DailyBotClient } from '../lib/client';
import { spec } from '../spec';
import {
  coreEventId,
  coreEvents,
  envelopeSchema,
  planEnvelopeSchema,
  planEventId,
  planEvents,
  planFamilies,
  webhookIdSchema
} from './event-schemas';

const targetSchema = z.object({ organizationId: z.uuid() });
const organizationSchema = z.object({ uuid: z.uuid(), name: z.string().min(1) });
const secretSchema = z.string().regex(/^[a-f0-9]{64}$/);
const registrationSchema = targetSchema.extend({
  hookId: webhookIdSchema,
  hookUrl: z.url(),
  secret: secretSchema
});
const createdSchema = z.object({ id: webhookIdSchema, url: z.string() });
// Deliveries carry an ISO string in the webhook guide, epoch seconds in the API reference:
// https://web.archive.org/web/20260520070037/https://www.dailybot.com/developers/api/webhooks/
const deliverySchema = envelopeSchema.extend({
  event_timestamp: z.union([
    envelopeSchema.shape.event_timestamp,
    z.number().transform(seconds => new Date(seconds * 1000).toISOString())
  ])
});
const isHttpsUrl = (value: string) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
};
const readOrganization = async (client: DailyBotClient) =>
  parseWithServiceError(
    organizationSchema,
    await client.getOrganization(),
    'DailyBot did not return a valid organization.'
  );

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

const createEventsGroup = (plan: boolean) => {
  const events = plan ? planEvents : coreEvents;
  const eventSet = new Set(events);
  const name = plan ? 'DailyBot Plan Events' : 'DailyBot Organization Events';

  return triggerGroup(spec, {
    key: plan ? 'plan_events' : 'organization_events',
    name,
    description: plan
      ? 'Task, board, project, and goal changes in DailyBot Plan (beta).'
      : 'Check-in and form responses, kudos, user activation, and team membership changes.',
    eventSchema: envelopeSchema
  })
    .webhook({
      autoRegistration: {
        webhookTargetList: async ctx => {
          if (ctx.input.pageToken != null) {
            throw createApiServiceError('DailyBot event targets do not support page tokens.');
          }
          const client = new DailyBotClient(ctx.auth);
          let organization: Awaited<ReturnType<typeof readOrganization>>;
          try {
            organization = await readOrganization(client);
          } catch (error) {
            const status = getUpstreamErrorStatus(error);
            if (status === 403 || status === 404) {
              return { targets: [], nextPageToken: null };
            }
            throw error;
          }
          if (plan) {
            try {
              await client.checkPlanAccess();
            } catch (error) {
              const status = getUpstreamErrorStatus(error);
              // https://www.dailybot.com/developers/plan/authentication/
              if (status === 402 || status === 403 || status === 404) {
                return { targets: [], nextPageToken: null };
              }
              throw error;
            }
          }
          const target = { organizationId: organization.uuid };
          return {
            targets: [
              {
                webhookTargetIdentifier: organization.uuid,
                webhookTargetPayload: target,
                name: organization.name,
                metadata: target,
                // DailyBot filters events by the subscriber's read permissions.
                targetOwnership: 'single_user' as const
              }
            ],
            nextPageToken: null
          };
        },
        webhookRegister: async ctx => {
          const client = new DailyBotClient(ctx.auth);
          const target = parseWithServiceError(
            targetSchema,
            ctx.input.webhookTargetPayload,
            'The selected DailyBot organization is invalid.'
          );
          const organization = await readOrganization(client);
          if (
            target.organizationId !== organization.uuid ||
            ctx.input.webhookTargetIdentifier !== organization.uuid
          ) {
            throw createApiServiceError('The selected DailyBot organization has changed.');
          }
          const url = ctx.input.webhookUrl;
          if (!isHttpsUrl(url)) {
            throw createApiServiceError('DailyBot requires an HTTPS webhook URL.');
          }
          if (plan) await client.checkPlanAccess();
          const secret = randomBytes(32).toString('hex');
          const result = await client.createWebhook({
            hook_url: url,
            name,
            subscriptions: events,
            bearer: secret
          });
          const parsed = createdSchema.safeParse(result);
          if (!parsed.success || parsed.data.url !== url) {
            const hook = createdSchema.pick({ id: true }).safeParse(result);
            if (hook.success)
              await client.deleteWebhook(hook.data.id, parsed.data?.url ?? url);
            throw createApiServiceError('DailyBot did not confirm the requested webhook URL.');
          }
          return {
            webhookRegistrationIdentifier: String(parsed.data.id),
            webhookRegistrationPayload: {
              ...target,
              hookId: parsed.data.id,
              hookUrl: url,
              secret
            }
          };
        },
        webhookUnregister: async ctx => {
          const registration = parseWithServiceError(
            registrationSchema,
            ctx.input.webhookRegistrationPayload,
            'The saved DailyBot webhook registration is invalid.'
          );
          const client = new DailyBotClient(ctx.auth);
          if ((await readOrganization(client)).uuid !== registration.organizationId) {
            throw createApiServiceError(
              'The current DailyBot key does not belong to the webhook organization.'
            );
          }
          // There is no documented read/list endpoint to confirm deletion on a 404.
          await client.deleteWebhook(registration.hookId, registration.hookUrl);
        }
      },
      process: async ctx => {
        const skip = (reason: string, status: number, headers?: Record<string, string>) => {
          const code = `dailybot_webhook_${reason}`;
          ctx.warn({ message: 'DailyBot webhook delivery not accepted.', reason: code });
          return skipWebhook(code, { status, headers, body: '' });
        };
        const { request, webhookRegistrationPayload } = ctx.input;
        const registration = registrationSchema.safeParse(webhookRegistrationPayload);
        if (!registration.success) return skip('registration_invalid', 500);
        if (request.method !== 'POST')
          return skip('method_not_allowed', 405, { Allow: 'POST' });

        // DailyBot documents an HTTPS bearer token, not a signature of the body.
        // The webhook guide names X-BEARER, the API reference the Authorization header.
        const bearer =
          request.headers.get('x-bearer') ??
          request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
        if (
          !secretSchema.safeParse(bearer).success ||
          !timingSafeStringEqual(registration.data.secret, bearer)
        ) {
          return skip('bearer_invalid', 401);
        }
        let body: unknown;
        try {
          body = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
          );
        } catch {
          return skip('body_invalid', 400);
        }
        const parsed = deliverySchema.safeParse(body);
        if (!parsed.success) return skip('envelope_invalid', 400);
        if (String(parsed.data.hook.id) !== String(registration.data.hookId))
          return skip('hook_mismatch', 403);
        if (!eventSet.has(parsed.data.event)) return skip('event_unsupported', 200);

        const age = Date.now() - Date.parse(parsed.data.event_timestamp);
        if (age > MAX_AGE_MS || age < -MAX_CLOCK_SKEW_MS)
          return skip('timestamp_outside_window', 401);
        let idempotencyKey: string;
        let payload = parsed.data;
        if (plan) {
          const record = planEnvelopeSchema.safeParse(parsed.data);
          if (
            !record.success ||
            record.data.body.event !== parsed.data.event ||
            !planFamilies.some(
              family =>
                family.entity === record.data.body.entity.type &&
                family.events.includes(parsed.data.event)
            )
          ) {
            return skip('plan_event_invalid', 400);
          }
          if (record.data.body.organization_uuid !== registration.data.organizationId) {
            return skip('organization_mismatch', 403);
          }
          payload = record.data;
          idempotencyKey = planEventId(record.data);
        } else {
          idempotencyKey = coreEventId(parsed.data);
        }
        // Automatic subscriptions route by the verified registration, not by matchers.
        return {
          events: [{ payload, idempotencyKey, matchers: [] }],
          response: { status: 200, body: '' }
        };
      }
    })
    .routingMatchers(async () => [])
    .build();
};

export const organizationEvents = createEventsGroup(false);
export const planEventGroup = createEventsGroup(true);
