import {
  createApiServiceError,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const userIdSchema = z.string().regex(/^[a-f0-9]{24}$/);
const configSchema = z.object({
  userId: userIdSchema
    .meta({ title: 'OnePageCRM user ID' })
    .describe('User ID from the administrator connection’s OnePageCRM API credentials.'),
  secretKey: z
    .string()
    .regex(/^[A-Fa-f0-9]{64}$/)
    .meta({ title: 'Webhook secret key' })
    .describe(
      'A unique 64-character hexadecimal secret. Enter the same value in the Webhooks app.'
    )
});

export const entities = [
  'contact',
  'company',
  'deal',
  'action',
  'note',
  'call',
  'meeting'
] as const;
export const reasons = [
  'created',
  'updated',
  'deleted',
  'undeleted',
  'completed',
  'uncompleted',
  'expected_close_date_updated',
  'changed_to_pending',
  'changed_to_won',
  'changed_to_lost'
] as const;

const recordSchema = z.object({ id: z.string().min(1) }).passthrough();
const envelopeSchema = z.object({
  type: z.string(),
  reason: z.string(),
  timestamp: z.number().int().nonnegative(),
  data: z.record(z.string(), z.unknown())
});

export const eventSchema = z.object({
  entity: z.enum(entities),
  reason: z.enum(reasons),
  timestamp: envelopeSchema.shape.timestamp,
  recordId: recordSchema.shape.id,
  record: recordSchema
});

const matcher = (userId: string) => ({ userId });
export const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.entity}:${event.recordId}:${event.reason}:${event.timestamp}`;

export function supportsReason(
  entity: (typeof entities)[number],
  reason: (typeof reasons)[number]
) {
  switch (reason) {
    case 'created':
    case 'updated':
    case 'deleted':
      return true;
    case 'undeleted':
      return entity !== 'company';
    case 'completed':
    case 'uncompleted':
      return entity === 'action';
    default:
      return entity === 'deal';
  }
}

export const crmEvents = triggerGroup(spec, {
  key: 'crm_events',
  name: 'CRM Events',
  description: 'Receive record and activity changes from the OnePageCRM Webhooks app.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: configSchema,
      fullConfigSchema: configSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a tenant registration restricted to the OnePageCRM administrator connection for this account.',
          'Enter that connection’s OnePageCRM user ID and a new random 64-character hexadecimal secret. Save this setup before creating or testing the provider webhook.',
          'As the same administrator, go to Apps > Webhooks in OnePageCRM and activate the Webhooks app.',
          `Add a webhook with target URL \`${ctx.input.webhookUrl}\`, format \`json\`, and the same secret key. Saving starts delivery immediately.`,
          'To stop delivery, remove the configuration in the OnePageCRM Webhooks app.'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        let parsed = configSchema.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!parsed.success) {
          throw createApiServiceError(
            'Enter a OnePageCRM administrator user ID and a 64-character hexadecimal webhook secret.'
          );
        }
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        ctx.warn({ message: 'OnePageCRM webhook ignored', reason });
        return skipWebhook(`onepage_webhook_${reason}`, {
          status,
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const registration = configSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_not_allowed', 405);

      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('json_invalid', 400);
      }
      // OnePageCRM sends no signature, account ID, or hook ID. A unique secret binds
      // the trusted administrator's webhook to this saved user registration.
      const received = z.object({ secretkey: z.string() }).safeParse(raw);
      if (
        !received.success ||
        !timingSafeStringEqual(registration.data.secretKey, received.data.secretkey)
      ) {
        return reject('secret_invalid', 401);
      }
      const body = envelopeSchema.safeParse(raw);
      if (!body.success) return reject('envelope_invalid', 400);
      const { type, reason, timestamp, data } = body.data;
      const entity = eventSchema.shape.entity.safeParse(type);
      const change = eventSchema.shape.reason.safeParse(reason);
      if (!entity.success || !change.success || !supportsReason(entity.data, change.data)) {
        return reject('event_unsupported', 200);
      }
      const record = recordSchema.safeParse(
        reason === 'deleted' ? { id: data.id } : data[type]
      );
      if (!record.success) return reject('record_invalid', 400);
      const payload = {
        entity: entity.data,
        reason: change.data,
        timestamp,
        recordId: record.data.id,
        record: record.data
      };
      return {
        response: { status: 200 },
        events: [
          {
            payload,
            matchers: [matcher(registration.data.userId)],
            idempotencyKey: eventId(payload)
          }
        ]
      };
    }
  })
  .routingMatchers(async ctx =>
    userIdSchema.safeParse(ctx.auth.userId).success ? [matcher(ctx.auth.userId)] : []
  )
  .build();
