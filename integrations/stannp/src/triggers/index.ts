import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { secretDigest, signingSecret, webhookMatcher } from '../lib/webhook-identity';
import { spec } from '../spec';

const numericId = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,31}$/)]);
const settings = z.object({
  secret: signingSecret,
  webhookId: z
    .string()
    .regex(/^[1-9]\d{0,31}$/)
    .optional()
    .describe('Webhook ID, if already known.')
});
const created = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
const retries = z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]);
const challenge = z.strictObject({
  webhook_id: z.literal(0),
  event: z.literal('test_url'),
  created,
  retries
});
const statusEvent = z.enum(['campaign_status', 'mailpiece_status']);
const object = z.object({
  id: numericId,
  status: z.string().min(1),
  type: z.string().nullish()
});
const envelope = z.object({
  event: z.string().min(1),
  webhook_id: numericId,
  created,
  retries
});
const notification = z.object({
  event: statusEvent,
  webhookId: z.string(),
  resourceId: z.string(),
  status: z.string(),
  resourceType: z.string().nullable(),
  occurredAt: created
});
type Notification = z.infer<typeof notification>;
const eventId = (item: Notification) =>
  `${item.webhookId}:${item.event}:${item.resourceId}:${item.status}:${item.occurredAt}`;

export const mailingEvents = triggerGroup(spec, {
  key: 'mailing_events',
  name: 'Stannp Mailing Events',
  description: 'Watch campaign and mailpiece status changes in Stannp.',
  eventSchema: notification
})
  .webhook({
    manualRegistration: {
      userConfigSchema: settings,
      fullConfigSchema: settings,
      setup: async ({ input }) => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. Generate a unique random signing secret of at least 24 characters. Connect with an API key from the Stannp account that owns the webhook, and enter the secret in the connection’s Webhook Signing Secret field. Do not reuse the secret for another hook or account.',
          '2. Enter the same signing secret here, along with the Stannp webhook ID if you already know it. Do not enter your API key in the webhook setup.',
          '3. Finish this setup before creating or testing the webhook in Stannp. A receiver awaiting setup rejects the Stannp URL test.',
          `4. In Settings → Webhooks, add this HTTPS URL: \`${input.webhookUrl}\`.`,
          '5. Use the same secret in Stannp and select Campaign Status and/or Mailpiece Status, then save. Stannp tests that the new URL returns HTTP 200.'
        ].join('\n')
      }),
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          settings,
          {
            ...input.partialWebhookRegistrationPayload,
            ...input.userWebhookRegistrationPayload
          },
          'Enter a unique webhook signing secret and, if known, a valid Stannp webhook ID.'
        )
      })
    },
    process: async ctx => {
      const { request } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Ignored Stannp webhook.', reason });
        return skipWebhook(`stannp_webhook_${reason}`, { status, body: '', headers });
      };
      const config = settings.safeParse(ctx.input.webhookRegistrationPayload);
      if (!config.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-stannp-signature');
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return reject('body_invalid', 400);
      }
      if (
        signature !== null &&
        (!/^[a-f0-9]{64}$/.test(signature) ||
          !verifyHmacSignature({
            secret: config.data.secret,
            payload: raw,
            signature,
            digest: 'hex'
          }))
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      // Stannp's pre-creation URL test has hook ID zero and carries no resource
      // data. It can be acknowledged without a secret, but never emits an event.
      if (challenge.safeParse(body).success)
        return { events: [], response: { status: 200, body: '' } };
      if (!signature) return reject('signature_missing', 401);
      const notice = envelope.safeParse(body);
      if (!notice.success) return reject('payload_invalid', 400);
      const webhookId = String(notice.data.webhook_id);
      // The per-hook secret establishes identity during initial setup, before
      // Stannp assigns the ID. Pin the ID too when supplied.
      if (config.data.webhookId && config.data.webhookId !== webhookId)
        return reject('hook_mismatch', 403);
      const kind = statusEvent.safeParse(notice.data.event);
      if (!kind.success) return reject('event_unsupported', 200);
      const field = kind.data === 'campaign_status' ? 'campaigns' : 'mailpieces';
      const batch = z.object({ [field]: z.array(object).min(1).max(50) }).safeParse(body);
      if (!batch.success) return reject('payload_invalid', 400);
      // The provider gives no timezone or signed request time. Deduplicate using
      // the original creation string, not the changing retries field.
      const matchers = [webhookMatcher(secretDigest(config.data.secret))];
      const events = new Map<
        string,
        { payload: Notification; matchers: typeof matchers; idempotencyKey: string }
      >();
      for (const item of batch.data[field]!) {
        const payload: Notification = {
          event: kind.data,
          webhookId,
          resourceId: String(item.id),
          status: item.status,
          resourceType: item.type ?? null,
          occurredAt: notice.data.created
        };
        const idempotencyKey = eventId(payload);
        events.set(idempotencyKey, { payload, matchers, idempotencyKey });
      }
      return { events: [...events.values()], response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.webhookSecretDigest ? [webhookMatcher(auth.webhookSecretDigest)] : []
  )
  .build();

export const mailingTriggers = (['campaign', 'mailpiece'] as const).map(family =>
  SlateTrigger.create(spec, {
    key: `${family}_status_changed`,
    name: `${family === 'campaign' ? 'Campaign' : 'Mailpiece'} Status Changed`,
    description: `A Stannp ${family} changed status.`
  })
    .triggerGroup(mailingEvents)
    .input(notification)
    .output(notification)
    .eventAttributes(['resourceId', 'status', 'resourceType'])
    .matches(payload => {
      const parsed = notification.safeParse(payload);
      return parsed.success && parsed.data.event === `${family}_status`;
    })
    .map(async ({ input }) => ({
      type: `${family}.status_changed`,
      id: eventId(input),
      output: input
    }))
    .build()
);
