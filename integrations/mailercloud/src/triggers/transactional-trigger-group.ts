import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { signingSecret } from './signing-secret';

const registration = z.object({ webhookSigningSecret: signingSecret });
const envelope = z.looseObject({ event: z.string().min(1) });
const mailEvent = envelope.extend({
  message_id: z.string().min(1),
  email: z.string().min(1),
  ts: z.int().nonnegative(),
  ts_event: z.int().nonnegative(),
  clickedURL: z.string().optional(),
  custom: z.record(z.string(), z.string()).optional()
});
const definitions = [
  ['Sent', 'email_sent', 'Transactional Email Sent', 'sent'],
  ['Delivered', 'email_delivered', 'Transactional Email Delivered', 'delivered'],
  ['Opened', 'email_opened', 'Transactional Email Opened', 'opened'],
  ['Clicked', 'email_clicked', 'Transactional Email Clicked', 'clicked'],
  ['Bounced', 'email_bounced', 'Transactional Email Bounced', 'bounced'],
  ['Spam', 'email_marked_as_spam', 'Transactional Email Marked as Spam', 'marked_as_spam'],
  ['Unsubscribed', 'email_unsubscribed', 'Transactional Email Unsubscribed', 'unsubscribed'],
  ['Reject', 'email_rejected', 'Transactional Email Rejected', 'rejected']
] as const;
const eventSchema = z.object({
  id: z.string().min(1),
  requestId: z.string().min(1),
  event: z.string().min(1),
  messageId: z.string().min(1),
  email: z.string().min(1),
  occurredAt: z.int().nonnegative(),
  details: mailEvent
});
const key = (secret: string) => Buffer.from(secret.slice('whsec_'.length), 'base64');
const matcher = (secret: string) => ({
  transactionalWebhook: createHash('sha256').update(key(secret)).digest('hex')
});

export const transactionalEvents = triggerGroup(spec, {
  key: 'transactional_email',
  name: 'Transactional Email Events',
  description:
    'Receives delivery and engagement events for Mailercloud Email API and SMTP sends.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. In Mailercloud, open **Transactional → Settings → Webhooks** and choose **Create Webhook**.',
          `2. Enter \`${ctx.input.webhookUrl}\` as the callback URL, select the events you want, leave **Payload signing** on, and create the webhook to obtain its signing secret.`,
          '3. Submit the signing secret to complete setup and enter the same secret in your Mailercloud connection. The callback rejects requests until setup is complete. Do not send sample data or start production sends until the setup is finished.',
          '4. To stop deliveries, disable or delete the transactional webhook in Mailercloud.'
        ].join('\n')
      }),
      finish: async ctx => {
        const saved = registration.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError(
            'Enter the Mailercloud signing secret beginning with whsec_.'
          );
        return { webhookRegistrationPayload: saved.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `mailercloud_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const header = request.headers.get('webhook-signature');
      const timestamp = request.headers.get('webhook-timestamp');
      const requestId = request.headers.get('request-id');
      if (!header || !timestamp || !requestId) return skip('signature_missing', 401);
      const signatures = header.split(/ +/);
      if (
        !/^\d{1,12}$/.test(timestamp) ||
        !/^[^\s,]{1,256}$/.test(requestId) ||
        !signatures.every(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value))
      )
        return skip('signature_malformed', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const body = Buffer.from(await request.arrayBuffer());
      const secret = saved.data.webhookSigningSecret;
      const signed = Buffer.concat([Buffer.from(`${requestId}.${timestamp}.`), body]);
      const signingKey = key(secret);
      // Only a secret issued for this webhook can authenticate its deliveries.
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret: signingKey,
            payload: signed,
            digest: 'base64',
            prefix: 'v1,',
            signature
          })
        )
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(json);
      if (!parsed.success) return skip('envelope_invalid', 400);
      if (!definitions.some(([event]) => event === parsed.data.event))
        return skip('event_unsupported', 200);
      const data = mailEvent.safeParse(json);
      if (!data.success) return skip('event_invalid', 400);
      const item = data.data;
      // Request-ID identifies the signed request; the underlying event time does
      // not depend on the attempt's signing time or request identifier.
      const id = createHash('sha256')
        .update(
          JSON.stringify([
            item.event,
            item.message_id,
            item.email,
            item.ts_event,
            item.clickedURL ?? null
          ])
        )
        .digest('hex');
      return {
        events: [
          {
            payload: {
              id,
              requestId,
              event: item.event,
              messageId: item.message_id,
              email: item.email,
              occurredAt: item.ts_event,
              details: item
            },
            matchers: [matcher(secret)],
            idempotencyKey: id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const secret = signingSecret.safeParse(ctx.auth.webhookSigningSecret);
    return secret.success ? [matcher(secret.data)] : [];
  })
  .build();

export const transactionalTriggers = definitions.map(([event, triggerKey, name, type]) => {
  const schema = eventSchema.extend({ event: z.literal(event) });
  return SlateTrigger.create(spec, { key: triggerKey, name })
    .triggerGroup(transactionalEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['messageId', 'event'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ({ input }) => ({ type: `email.${type}`, id: input.id, output: input }))
    .build();
});
