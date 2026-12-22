import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const signingConfig = z.object({
  signingSecret: z
    .string()
    .min(1)
    .describe('The signing secret from the Userlist webhook endpoint settings.')
});
const entity = z
  .object({
    id: z.string().min(1),
    identifier: z.string().nullish(),
    properties: z.record(z.string(), z.unknown()).optional()
  })
  .passthrough();
const eventSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    scope: z.literal('userlist'),
    occurred_at: z.string().min(1),
    user: entity.nullish(),
    company: entity.nullish(),
    relationship: entity.nullish(),
    properties: z
      .object({ message_id: z.string().min(1).nullish() })
      .passthrough()
      .nullish()
  })
  .passthrough();

const events = [
  ['user_created', 'User Created', 'user.created', 'user'],
  ['user_updated', 'User Updated', 'user.updated', 'user'],
  ['user_subscribed', 'User Subscribed', 'user.subscribed', 'user'],
  ['user_unsubscribed', 'User Unsubscribed', 'user.unsubscribed', 'user'],
  ['company_created', 'Company Created', 'company.created', 'company'],
  ['company_updated', 'Company Updated', 'company.updated', 'company'],
  ['relationship_created', 'Relationship Created', 'relationship.created', 'relationship'],
  ['relationship_updated', 'Relationship Updated', 'relationship.updated', 'relationship'],
  ['form_submitted', 'Form Submitted', 'form.submitted', 'user'],
  ['message_enqueued', 'Message Enqueued', 'message.enqueued', 'user'],
  ['message_opened', 'Message Opened', 'message.opened', 'user'],
  ['message_clicked', 'Message Clicked', 'message.clicked', 'user'],
  ['message_bounced', 'Message Bounced', 'message.bounced', 'user'],
  ['message_reported', 'Message Reported', 'message.reported', 'user']
] as const;

// Userlist supplies no account or endpoint ID in the signed envelope. The
// endpoint-specific secret binds the registration and connections sharing it.
const matcher = (secret: string) => ({
  endpoint: createHash('sha256').update(secret).digest('hex')
});

export const activity = triggerGroup(spec, {
  key: 'activity',
  name: 'Userlist Activity',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: signingConfig,
      fullConfigSchema: signingConfig,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In Userlist, open Integrations > Webhooks and add an endpoint. Leave delivery disabled while you set it up.',
          `2. Set the Endpoint URL to \`${ctx.input.webhookUrl}\` and select the events you want to receive.`,
          '3. Save the disabled endpoint, then copy its signing secret into this form and into the Webhook Signing Secret field on each Userlist connection that should receive it.',
          '4. Finish setup here before enabling or testing deliveries in Userlist. Deliveries sent before setup is finished are rejected.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          signingConfig,
          ctx.input.userWebhookRegistrationPayload,
          'Enter the signing secret from your Userlist webhook endpoint.'
        )
      })
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Userlist webhook delivery ignored', reason });
        return skipWebhook(`userlist_webhook_${reason}`, { status, headers, body: '' });
      };
      const registration = signingConfig.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const signatureHeader = request.headers.get('x-userlist-signature');
      if (!signatureHeader) return reject('signature_missing', 401);
      const parts = /^t=(\d{1,12}),\s*v1=([a-f0-9]{64})$/.exec(signatureHeader);
      if (!parts) return reject('signature_invalid', 401);
      const [, timestamp, signature] = parts;
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('request_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: registration.data.signingSecret,
          signature: signature!,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const event = eventSchema.safeParse(body);
      if (!event.success) return reject('envelope_invalid', 400);
      const supported = events.find(([name]) => name === event.data.name);
      if (!supported) return reject('event_unsupported', 200);
      if (!event.data[supported[3]]) return reject('entity_missing', 400);
      return {
        events: [
          {
            payload: event.data,
            matchers: [matcher(registration.data.signingSecret)],
            idempotencyKey: event.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.webhookSigningSecret ? [matcher(ctx.auth.webhookSigningSecret)] : []
  )
  .build();

const outputSchema = z.object({
  eventId: z.string(),
  occurredAt: z.string(),
  entityId: z.string(),
  identifier: z.string().nullable(),
  userId: z.string().nullable(),
  companyId: z.string().nullable(),
  messageId: z.string().nullable(),
  payload: eventSchema
});

export const activityTriggers = events.map(([key, name, type, resource]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(activity)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['entityId', 'identifier', 'userId', 'companyId', 'messageId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.name === key && !!event.data[resource];
    })
    .map(async ctx => {
      const eventEntity = ctx.input[resource];
      if (!eventEntity)
        throw createApiServiceError(`The Userlist event is missing its ${resource}.`);
      return {
        type,
        id: ctx.input.id,
        output: {
          eventId: ctx.input.id,
          occurredAt: ctx.input.occurred_at,
          entityId: eventEntity.id,
          identifier: eventEntity.identifier ?? null,
          userId: ctx.input.user?.id ?? null,
          companyId: ctx.input.company?.id ?? null,
          messageId: ctx.input.properties?.message_id ?? null,
          payload: ctx.input
        }
      };
    })
    .build()
);
