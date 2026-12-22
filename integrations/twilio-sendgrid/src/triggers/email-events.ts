import { createPublicKey, verify } from 'node:crypto';
import { getUpstreamErrorStatus, SlateTrigger, skipWebhook, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { twilioSendGridServiceError } from '../lib/errors';
import { spec } from '../spec';

const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const hookId = z.uuid();
const account = z.object({
  user_id: z.number().int().positive(),
  username: z.string().min(1)
});
const target = z.object({
  accountId: z.number().int().positive(),
  region: z.enum(['global', 'eu'])
});
const registration = target.extend({
  hookId,
  url: httpsUrl,
  publicKey: z.string().min(1).max(512)
});
const identity = (value: z.infer<typeof target>) => `${value.region}:${value.accountId}`;
const settings = { delivered: true, bounce: true, dropped: true } as const;
const eventType = z.enum(['delivered', 'bounce', 'dropped']);
const envelope = z.object({ event: z.string().min(1) });
const incoming = envelope.extend({
  event: eventType,
  email: z.string().min(1),
  timestamp: z.number().int().nonnegative().max(253402300799),
  sg_event_id: z.string().min(1).max(100),
  sg_message_id: z.string().trim().min(1).optional(),
  reason: z.string().optional()
});
const eventSchema = z.object({ origin: z.string(), event: incoming });
const output = z.object({
  eventId: z.string(),
  status: eventType,
  recipient: z.string(),
  messageId: z.string().optional(),
  reason: z.string().optional(),
  occurredAt: z.string()
});
const keyFor = (origin: string, eventId: string) => `sendgrid:${origin}:${eventId}`;
const listSchema = z.object({ webhooks: z.array(z.object({ id: hookId })) });
const readIdentity = async (client: Client, region: z.infer<typeof target>['region']) => {
  const parsed = account.safeParse(await client.getWebhookAccount());
  if (!parsed.success)
    throw twilioSendGridServiceError('SendGrid did not return an account ID.');
  return { accountId: parsed.data.user_id, region, username: parsed.data.username };
};
const keyFrom = (encoded: string) => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  try {
    const key = createPublicKey({
      key: Buffer.from(encoded, 'base64'),
      format: 'der',
      type: 'spki'
    });
    return key.asymmetricKeyType === 'ec' ? key : null;
  } catch {
    return null;
  }
};

// https://www.twilio.com/docs/sendgrid/api-reference/webhooks/create-an-event-webhook
export const emailEvents = triggerGroup(spec, {
  key: 'email_events',
  name: 'Email Delivery Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw twilioSendGridServiceError(
            'SendGrid account discovery does not accept a page token.'
          );
        }
        const region = ctx.config.region === 'eu' ? 'eu' : 'global';
        const client = new Client({ token: ctx.auth.token, region });
        try {
          const current = await readIdentity(client, region);
          await client.listEventWebhooks();
          return {
            targets: [
              {
                webhookTargetIdentifier: identity(current),
                webhookTargetPayload: { region, accountId: current.accountId },
                name: current.username,
                targetOwnership: 'multi_user',
                metadata: { region }
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 403)
            return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const selected = target.safeParse(ctx.input.webhookTargetPayload);
        const url = httpsUrl.safeParse(ctx.input.webhookUrl);
        const region = ctx.config.region === 'eu' ? 'eu' : 'global';
        const client = new Client({ token: ctx.auth.token, region });
        const current = await readIdentity(client, region);
        if (
          !selected.success ||
          !url.success ||
          identity(selected.data) !== identity(current) ||
          ctx.input.webhookTargetIdentifier !== identity(current)
        ) {
          throw twilioSendGridServiceError(
            'SendGrid webhook target or URL does not match the connection.'
          );
        }
        const created = await client.createEventWebhook({
          enabled: false,
          url: url.data,
          friendlyName: 'Email Delivery Events',
          ...settings
        });
        const id = hookId.safeParse(created?.id);
        if (!id.success)
          throw twilioSendGridServiceError('SendGrid did not return a valid new webhook ID.');
        try {
          if (created.url !== url.data || created.enabled !== false) {
            throw twilioSendGridServiceError(
              'SendGrid did not create the requested disabled webhook.'
            );
          }
          const signing = await client.toggleEventWebhookSignatureVerification(id.data, true);
          const saved = registration.safeParse({
            ...current,
            hookId: id.data,
            url: url.data,
            publicKey: signing?.public_key
          });
          if (signing?.id !== id.data || !saved.success || !keyFrom(saved.data.publicKey)) {
            throw twilioSendGridServiceError(
              'SendGrid did not return a valid webhook public key.'
            );
          }
          // SendGrid requires the URL on every settings update.
          await client.updateEventWebhookSettings(id.data, {
            enabled: true,
            url: url.data,
            ...settings
          });
          const hook = await client.getEventWebhook(id.data, true);
          const otherEvents = [
            'account_status_change',
            'group_resubscribe',
            'group_unsubscribe',
            'spam_report',
            'deferred',
            'unsubscribe',
            'processed',
            'open',
            'click'
          ] as const;
          if (
            hook?.id !== id.data ||
            hook.url !== url.data ||
            hook.enabled !== true ||
            hook.public_key !== saved.data.publicKey ||
            hook.oauth_token_url ||
            !Object.keys(settings).every(event => hook[event] === true) ||
            otherEvents.some(event => hook[event] === true)
          ) {
            throw twilioSendGridServiceError(
              'SendGrid webhook settings did not match the requested events.'
            );
          }
          return {
            webhookRegistrationIdentifier: id.data,
            webhookRegistrationPayload: saved.data
          };
        } catch (error) {
          await client.deleteEventWebhook(id.data);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        const region = ctx.config.region === 'eu' ? 'eu' : 'global';
        const client = new Client({ token: ctx.auth.token, region });
        if (
          !saved.success ||
          !keyFrom(saved.data.publicKey) ||
          identity(saved.data) !== identity(await readIdentity(client, region))
        ) {
          throw twilioSendGridServiceError(
            'Saved SendGrid webhook does not match the connected account.'
          );
        }
        try {
          const hook = await client.getEventWebhook(saved.data.hookId);
          // GET documents public_key only when signing is enabled. Its absence
          // is acceptable for cleanup, never for registration or delivery.
          if (
            hook?.id !== saved.data.hookId ||
            hook.url !== saved.data.url ||
            (hook.public_key !== undefined && hook.public_key !== saved.data.publicKey)
          ) {
            throw twilioSendGridServiceError(
              'Saved SendGrid webhook no longer matches the endpoint.'
            );
          }
          await client.deleteEventWebhook(saved.data.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const list = listSchema.safeParse(await client.listEventWebhooks());
          if (
            !list.success ||
            list.data.webhooks.some(hook => hook.id === saved.data.hookId)
          ) {
            throw error;
          }
        }
      }
    },
    // https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook-security-features
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(reason);
        return skipWebhook(`twilio_sendgrid_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      const key = saved.success ? keyFrom(saved.data.publicKey) : null;
      if (!saved.success || !key) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const timestamp = request.headers.get('x-twilio-email-event-webhook-timestamp') ?? '';
      const signature = request.headers.get('x-twilio-email-event-webhook-signature') ?? '';
      // Check the signed request timestamp, not the age of individual events.
      // SendGrid documents retries but does not guarantee a fresh timestamp.
      if (
        !/^\d{10}$/.test(timestamp) ||
        Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
        !/^[A-Za-z0-9+/]{40,140}={0,2}$/.test(signature)
      ) {
        return skip('signature_invalid', 401);
      }
      const bytes = Buffer.from(await request.arrayBuffer());
      // The verification key is unique to the saved endpoint; SendGrid sends no hook ID.
      if (
        !verify(
          'sha256',
          Buffer.concat([Buffer.from(timestamp), bytes]),
          key,
          Buffer.from(signature, 'base64')
        )
      ) {
        return skip('signature_invalid', 401);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return skip('json_invalid', 400);
      }
      if (!Array.isArray(payload)) return skip('envelope_invalid', 400);
      const origin = identity(saved.data);
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; matchers: []; idempotencyKey: string }
      >();
      let malformed = false;
      for (const item of payload) {
        const kind = envelope.safeParse(item);
        if (!kind.success) {
          malformed = true;
          ctx.warn('invalid_event');
          continue;
        }
        if (!eventType.safeParse(kind.data.event).success) continue;
        const event = incoming.safeParse(item);
        if (!event.success) {
          malformed = true;
          ctx.warn('invalid_event');
          continue;
        }
        const idempotencyKey = keyFor(origin, event.data.sg_event_id);
        events.set(idempotencyKey, {
          payload: { origin, event: event.data },
          matchers: [],
          idempotencyKey
        });
      }
      if (!events.size) {
        return malformed ? skip('envelope_invalid', 400) : skip('no_supported_events', 200);
      }
      return { events: [...events.values()], response: { status: 200, body: '' } };
    }
  })
  // Automatic webhook routing uses the target subscription.
  .routingMatchers(async () => [])
  .build();

const deliveryTrigger = (
  key: string,
  name: string,
  matches: (event: z.infer<typeof eventType>) => boolean
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(emailEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['status', 'messageId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && matches(event.data.event.event);
    })
    .map(async ctx => {
      const { origin, event } = ctx.input;
      return {
        type: `email.${event.event}`,
        id: keyFor(origin, event.sg_event_id),
        output: {
          eventId: event.sg_event_id,
          status: event.event,
          recipient: event.email,
          messageId: event.sg_message_id,
          reason: event.reason,
          occurredAt: new Date(event.timestamp * 1000).toISOString()
        }
      };
    })
    .build();

export const emailDelivered = deliveryTrigger(
  'email_delivered',
  'Email Delivered',
  value => value === 'delivered'
);
export const emailDeliveryFailed = deliveryTrigger(
  'email_delivery_failed',
  'Email Delivery Failed',
  value => value === 'bounce' || value === 'dropped'
);
