import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { MailtrapClient } from '../lib/client';
import { spec } from '../spec';

const stream = z.enum(['transactional', 'bulk']);
const eventTypes = {
  delivery: ['delivery'],
  bounce: ['bounce', 'soft bounce'],
  rejection: ['suspension', 'reject'],
  engagement: ['open', 'click'],
  subscription: ['spam', 'unsubscribe']
} as const;
const deliveryEventSchema = z.enum(Object.values(eventTypes).flat());
// Mailtrap's create/list API uses a different enum than delivered JSON.
// The guide mentions subscription_preferences_update, but both enums in the
// published management OpenAPI omit it. Use the supported intersection.
const registerEventNames = {
  delivery: 'delivery',
  'soft bounce': 'soft_bounce',
  bounce: 'bounce',
  suspension: 'suspension',
  reject: 'reject',
  open: 'open',
  click: 'click',
  spam: 'spam_complaint',
  unsubscribe: 'unsubscribe'
} as const satisfies Record<z.infer<typeof deliveryEventSchema>, string>;
const registerEventSchema = z.enum(Object.values(registerEventNames));
const apiEvents = deliveryEventSchema.options.map(event => registerEventNames[event]);
const eventSchema = z
  .object({
    event: deliveryEventSchema,
    event_id: z.string().min(1),
    message_id: z.string().min(1),
    email: z.string(),
    timestamp: z.number().int(),
    sending_domain_name: z.string().min(1),
    sending_stream: stream,
    domain_id: z.number().int().positive().optional()
  })
  .passthrough();
const domainSchema = z.object({
  id: z.number().int().positive(),
  domain_name: z.string().min(1),
  demo: z.boolean(),
  dns_verified: z.boolean(),
  permissions: z.object({ can_update: z.boolean() })
});
const targetSchema = z.object({
  domainId: z.number().int().positive(),
  domainName: z.string().min(1),
  stream
});
const hookId = z.number().int().positive();
const registrationSchema = targetSchema.extend({
  hookId,
  url: z.string().url(),
  signingSecret: z.string().min(1)
});
const createdSchema = z.object({
  data: z.object({
    id: hookId,
    signing_secret: z.string().min(1),
    url: z.url(),
    active: z.literal(true),
    webhook_type: z.literal('email_sending'),
    payload_format: z.literal('json'),
    sending_stream: stream,
    domain_id: hookId,
    event_types: z.array(registerEventSchema)
  })
});
const hookListSchema = z.object({
  data: z.array(z.object({ id: hookId }))
});
const targetId = (target: z.infer<typeof targetSchema>) =>
  `${target.domainId}:${target.stream}`;
export let sendingEvents = triggerGroup(spec, {
  key: 'sending',
  name: 'Email Sending Events',
  description:
    'Receive delivery, engagement, and subscription events for Mailtrap sending domains.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Mailtrap sending domains are not paginated.');
        }
        let client = new MailtrapClient(ctx.auth);
        let response: unknown;
        try {
          response = await client.listSendingDomains();
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 403 || getUpstreamErrorStatus(error) === 404)
            return { targets: [], nextPageToken: null, isPartial: true };
          throw error;
        }
        let { data } = parseWithServiceError(
          z.object({ data: z.array(domainSchema) }),
          response,
          'Invalid Mailtrap sending domain list.'
        );
        let domains = new Map(data.map(domain => [domain.id, domain]));
        return {
          targets: [...domains.values()]
            .filter(
              domain => domain.dns_verified && !domain.demo && domain.permissions.can_update
            )
            .flatMap(domain =>
              stream.options.map(sendingStream => {
                let target = {
                  domainId: domain.id,
                  domainName: domain.domain_name,
                  stream: sendingStream
                };
                return {
                  webhookTargetIdentifier: targetId(target),
                  name: `${target.domainName} (${sendingStream})`,
                  targetOwnership: 'multi_user' as const,
                  metadata: target,
                  webhookTargetPayload: target
                };
              })
            ),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        let target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Mailtrap sending webhook target.'
        );
        let endpoint = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        let url = endpoint.success ? new URL(endpoint.data) : null;
        if (
          targetId(target) !== ctx.input.webhookTargetIdentifier ||
          !url ||
          url.protocol !== 'https:' ||
          url.port ||
          url.username ||
          url.password ||
          url.hash
        ) {
          throw createApiServiceError(
            'Mailtrap requires a valid sending target and HTTPS URL on port 443.'
          );
        }
        let client = new MailtrapClient(ctx.auth);
        let domain = parseWithServiceError(
          domainSchema,
          await client.getSendingDomain(target.domainId),
          'Invalid Mailtrap sending domain.'
        );
        if (
          domain.id !== target.domainId ||
          domain.domain_name !== target.domainName ||
          !domain.dns_verified ||
          domain.demo ||
          !domain.permissions.can_update
        ) {
          throw createApiServiceError(
            'The Mailtrap sending domain changed or cannot be managed.'
          );
        }
        let response = await client.createSendingWebhook({
          url: ctx.input.webhookUrl,
          sending_stream: target.stream,
          domain_id: target.domainId,
          event_types: apiEvents
        });
        let parsed = createdSchema.safeParse(response);
        let hook = parsed.data?.data;
        if (
          !hook ||
          hook.url !== ctx.input.webhookUrl ||
          hook.sending_stream !== target.stream ||
          hook.domain_id !== target.domainId ||
          hook.event_types.length !== apiEvents.length ||
          !apiEvents.every(event => hook.event_types.includes(event))
        ) {
          let recoverable = z.object({ data: z.object({ id: hookId }) }).safeParse(response);
          if (recoverable.success) await client.deleteSendingWebhook(recoverable.data.data.id);
          throw createApiServiceError(
            'Mailtrap did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(hook.id),
          webhookRegistrationPayload: {
            ...target,
            hookId: hook.id,
            url: hook.url,
            signingSecret: hook.signing_secret
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Mailtrap sending webhook.'
        );
        let client = new MailtrapClient(ctx.auth);
        let domain = parseWithServiceError(
          domainSchema,
          await client.getSendingDomain(saved.domainId),
          'Invalid Mailtrap sending domain.'
        );
        if (
          domain.id !== saved.domainId ||
          domain.domain_name !== saved.domainName ||
          !domain.permissions.can_update
        )
          throw createApiServiceError(
            'Cannot confirm access to the saved Mailtrap sending domain.'
          );
        try {
          let { data: hook } = parseWithServiceError(
            z.object({
              data: z.object({
                id: hookId,
                domain_id: hookId,
                url: z.string(),
                sending_stream: stream
              })
            }),
            await client.getSendingWebhook(saved.hookId),
            'Invalid Mailtrap sending webhook.'
          );
          if (
            hook.id !== saved.hookId ||
            hook.domain_id !== saved.domainId ||
            hook.url !== saved.url ||
            hook.sending_stream !== saved.stream
          )
            throw createApiServiceError(
              'The saved Mailtrap webhook does not match the current webhook.'
            );
          await client.deleteSendingWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          let { data } = parseWithServiceError(
            hookListSchema,
            await client.listSendingWebhooks(),
            'Invalid Mailtrap webhook list.'
          );
          if (data.some(hook => hook.id === saved.hookId)) throw error;
        }
      }
    },
    process: async ctx => {
      let reject = (what: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`mailtrap_webhook_${what}`);
        return skipWebhook(`mailtrap_webhook_${what}`, { status, headers, body: '' });
      };
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      let signature = request.headers.get('Mailtrap-Signature');
      if (!signature || !/^[a-f0-9]{64}$/i.test(signature))
        return reject('signature_invalid', 401);
      let raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          digest: 'hex',
          signature: signature.toLowerCase()
        })
      )
        return reject('signature_invalid', 401);
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      let envelope = z
        .object({ events: z.array(z.object({ event: z.string() }).passthrough()) })
        .safeParse(decoded);
      if (!envelope.success) return reject('envelope_invalid', 400);
      let events: {
        payload: z.infer<typeof eventSchema>;
        idempotencyKey: string;
        matchers: [];
      }[] = [];
      let seen = new Set<string>();
      for (let item of envelope.data.events) {
        if (!deliveryEventSchema.safeParse(item.event).success) continue;
        let event = eventSchema.safeParse(item);
        if (!event.success) return reject('event_invalid', 400);
        let payload = event.data;
        if (
          payload.sending_stream !== saved.data.stream ||
          payload.sending_domain_name.toLowerCase() !== saved.data.domainName.toLowerCase() ||
          (payload.domain_id !== undefined && payload.domain_id !== saved.data.domainId)
        )
          return reject('identity_mismatch', 403);
        if (seen.has(payload.event_id)) continue;
        seen.add(payload.event_id);
        // The provider signs the batch, but does not sign a delivery time. An
        // event timestamp can legitimately be old after retries; use the event ID.
        events.push({ payload, idempotencyKey: payload.event_id, matchers: [] });
      }
      if (!events.length) return reject('event_unsupported', 200);
      return { events, response: { status: 200, body: '' } };
    }
  })
  // Automatic registration routes by the verified target subscription.
  .routingMatchers(async () => [])
  .build();

const outputSchema = z.object({
  event: z.string(),
  eventId: z.string(),
  messageId: z.string(),
  recipient: z.string(),
  sendingDomain: z.string(),
  sendingStream: stream,
  timestamp: z.number(),
  details: eventSchema
});

export let sendingTriggers = (
  [
    ['delivery', 'email_delivered', 'Email Delivered'],
    ['bounce', 'email_bounced', 'Email Bounced'],
    ['rejection', 'email_blocked', 'Email Blocked'],
    ['engagement', 'email_engaged', 'Email Engagement'],
    ['subscription', 'subscription_changed', 'Subscription Changed']
  ] as const
).map(([family, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(sendingEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['event', 'messageId', 'sendingDomain', 'sendingStream'])
    .matches(payload => {
      let result = eventSchema.safeParse(payload);
      return (
        result.success && (eventTypes[family] as readonly string[]).includes(result.data.event)
      );
    })
    .map(async ({ input }) => ({
      type: `email.${input.event.replaceAll(' ', '_')}`,
      id: input.event_id,
      output: {
        event: input.event,
        eventId: input.event_id,
        messageId: input.message_id,
        recipient: input.email,
        sendingDomain: input.sending_domain_name,
        sendingStream: input.sending_stream,
        timestamp: input.timestamp,
        details: input
      }
    }))
    .build()
);
