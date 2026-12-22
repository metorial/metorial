import { createHash, randomBytes } from 'node:crypto';
import {
  createHmacSignature,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const topics = [
  ['email/sent', 'email_sent', 'Email Sent'],
  ['email/delivered', 'email_delivered', 'Email Delivered'],
  ['email/opened', 'email_opened', 'Email Opened'],
  ['email/clicked', 'email_clicked', 'Email Clicked'],
  ['email/bounced', 'email_bounced', 'Email Bounced'],
  ['email/spam', 'email_reported_as_spam', 'Email Reported as Spam'],
  ['email/unsubscribed', 'email_unsubscribed', 'Email Unsubscribed'],
  ['newsletter/subscribed', 'newsletter_subscribed', 'Newsletter Subscribed'],
  ['sms/sent', 'sms_sent', 'SMS Sent'],
  ['sms/clicked', 'sms_clicked', 'SMS Clicked'],
  ['sms/unsubscribed', 'sms_unsubscribed', 'SMS Unsubscribed'],
  ['email-suppression/added', 'email_suppression_added', 'Email Suppression Added'],
  ['email-suppression/removed', 'email_suppression_removed', 'Email Suppression Removed']
] as const;
const topicSchema = z.enum(topics.map(([topic]) => topic));
const text = z.string().min(1);
const stamp = z.iso.datetime({ offset: true });
const userConfigSchema = z.object({
  storeId: z.string().trim().min(1).max(255).describe('Store ID from Settings > API Keys.'),
  signingSecret: text.max(1024).describe('Shared secret shown in Remarkety Outgoing Webhooks.')
});
const registrationSchema = userConfigSchema.extend({
  nonce: z.string().regex(/^[a-f0-9]{64}$/)
});
const optionalText = z.string().nullish();
const payloadSchema = z
  .object({
    timestamp: stamp,
    email: optionalText,
    campaign_id: z.union([z.number(), z.string()]).nullish(),
    campaign_name: optionalText,
    umk: optionalText,
    link_url: optionalText,
    to: optionalText,
    url: optionalText,
    phone_number: optionalText,
    type: optionalText,
    reason: optionalText
  })
  .passthrough();
const outputSchema = z.object({
  storeId: z.string(),
  occurredAt: stamp,
  email: z.string().nullable(),
  phoneNumber: z.string().nullable(),
  campaignId: z.string().nullable(),
  messageId: z.string().nullable(),
  data: payloadSchema
});
const eventSchema = outputSchema.extend({ topic: topicSchema, eventId: text });
const receiverParam = 'remarkety_topic_key';
const topicKey = (nonce: string, topic: string) =>
  createHmacSignature({ secret: nonce, payload: topic, digest: 'hex' });
const storeMatcher = (storeId: string) => ({ storeId: storeId.trim() });

export const engagement = triggerGroup(spec, {
  key: 'engagement',
  name: 'Remarkety Engagement',
  description:
    'Receive email, SMS, newsletter, and suppression events from a Remarkety store.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => {
        const nonce = randomBytes(32).toString('hex');
        const urls = topics.map(([topic]) => {
          const url = new URL(ctx.input.webhookUrl);
          url.searchParams.set(receiverParam, topicKey(nonce, topic));
          return `- \`${topic}\`: \`${url.href}\``;
        });
        return {
          partialWebhookRegistrationPayload: { nonce },
          webhookSetupDocument: [
            '1. Ask Remarkety Support to enable Outgoing Webhooks for your store.',
            '2. Enter the Store ID from Settings > API Keys and the shared secret from Settings > Outgoing Webhooks. Complete this setup before you save or test any receiving URL in Remarkety; requests cannot be accepted until setup is complete.',
            '3. In Settings > Outgoing Webhooks, add one endpoint per topic you want to receive, using the corresponding exact URL below. Keep these URLs private and do not reuse one topic’s URL for another.',
            ...urls
          ].join('\n')
        };
      },
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          {
            ...ctx.input.userWebhookRegistrationPayload,
            nonce: ctx.input.partialWebhookRegistrationPayload.nonce
          },
          'Provide the Remarkety Store ID and Outgoing Webhooks shared secret.'
        )
      })
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `remarkety_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('X-Event-Hmac-SHA256');
      if (!signature) return skip('signature_missing', 401);
      // The reference header example is hex; its verification sample uses base64.
      const digest = /^[a-f0-9]{64}$/.test(signature)
        ? 'hex'
        : /^[A-Za-z0-9+/]{43}=$/.test(signature)
          ? 'base64'
          : null;
      if (!digest) return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      const { nonce, signingSecret, storeId } = registration.data;
      if (!verifyHmacSignature({ secret: signingSecret, payload: raw, digest, signature })) {
        return skip('signature_invalid', 401);
      }

      const topic = topicSchema.safeParse(request.headers.get('X-Event-Topic'));
      if (!topic.success) return skip('topic_unsupported', 200);
      // Remarkety signs only the body, which contains neither the store ID nor the topic.
      const keys = new URL(request.url).searchParams.getAll(receiverParam);
      if (keys.length !== 1 || !timingSafeStringEqual(topicKey(nonce, topic.data), keys[0])) {
        return skip('identity_mismatch', 403);
      }
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const data = payloadSchema.safeParse(decoded);
      if (!data.success) return skip('event_invalid', 400);
      const event = data.data;
      const phoneNumber = topic.data === 'sms/unsubscribed' ? event.phone_number : event.to;
      if (
        (topic.data.startsWith('sms/') ? !phoneNumber : !event.email) ||
        (topic.data === 'email/clicked' && !event.link_url) ||
        (topic.data === 'sms/clicked' && !event.url) ||
        (topic.data.startsWith('email-suppression/') && !event.type)
      ) {
        return skip('event_invalid', 400);
      }
      // Retries reuse the signed event timestamp and can continue for two hours.
      const age = Date.now() - Date.parse(event.timestamp);
      if (!Number.isFinite(age) || age < -300_000 || age > 7_500_000) {
        return skip('timestamp_outside_window', 401);
      }
      const eventId = `${topic.data}:${createHash('sha256').update(raw).digest('hex')}`;
      return {
        events: [
          {
            idempotencyKey: eventId,
            matchers: [storeMatcher(storeId)],
            payload: {
              topic: topic.data,
              eventId,
              storeId,
              occurredAt: event.timestamp,
              email: event.email ?? null,
              phoneNumber: phoneNumber ?? null,
              campaignId: event.campaign_id == null ? null : String(event.campaign_id),
              messageId: event.umk ?? null,
              data: event
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => [storeMatcher(ctx.auth.storeId)])
  .build();

export const engagementTriggers = topics.map(([topic, key, name]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Receive the Remarkety ${topic} event.`
  })
    .triggerGroup(engagement)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['storeId', 'campaignId', 'messageId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.topic === topic;
    })
    .map(async ctx => ({
      type: topic.replace('/', '.').replace('-', '_'),
      id: ctx.input.eventId,
      output: outputSchema.parse(ctx.input)
    }))
    .build()
);
