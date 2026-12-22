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
const envelope = z.object({ event: z.string().min(1), details: z.looseObject({}) });
const details = z.looseObject({
  email: z.string().trim().min(1),
  campaignid: z.union([z.string(), z.int()]).optional(),
  txid: z.union([z.string().min(1), z.int()]).optional(),
  CampaignTxID: z.union([z.string().min(1), z.int()]).optional(),
  campaigntxid: z.union([z.string().min(1), z.int()]).optional(),
  autorespondertxid: z.union([z.string().min(1), z.int()]).optional()
});
const definitions = [
  ['delivered', 'email_delivered', 'Email Delivered', 'deliverydate'],
  ['bounce', 'email_bounced', 'Email Bounced', 'bouncedate'],
  ['opened', 'email_opened', 'Email Opened', 'opendate'],
  ['clicked', 'email_clicked', 'Email Clicked', 'clickdate'],
  ['unsubscribed', 'email_unsubscribed', 'Email Unsubscribed', 'unsubscribedate'],
  ['spam-complaint', 'email_spam_complaint', 'Email Spam Complaint', 'spamcomplaintdate']
] as const;
const eventSchema = z.object({
  id: z.string().min(1),
  event: z.enum([
    'delivered',
    'bounce',
    'opened',
    'clicked',
    'unsubscribed',
    'spam-complaint'
  ]),
  messageId: z.string().min(1),
  messageKind: z.enum(['transactional', 'campaign', 'autoresponder']),
  email: z.string().min(1),
  campaignId: z.string().optional(),
  occurredAt: z.string().min(1),
  details
});

const matcher = (secret: string) => ({
  domainWebhook: createHash('sha256').update(secret).digest('hex')
});

export const emailEvents = triggerGroup(spec, {
  key: 'email_events',
  name: 'Email Events',
  description: 'Receives engagement and delivery events from a verified sending domain.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. In Enginemailer, open **Domains → your verified sending domain → Webhooks** and generate a signing secret. Use the same secret in this setup and in the Enginemailer connection that should receive the events.',
          '2. Complete this setup before saving or testing the callback URL. The URL rejects requests until setup is complete.',
          `3. Set \`${ctx.input.webhookUrl}\` as the callback URL for each event you want, and enable the webhook. Enginemailer does not retry failed deliveries.`,
          '4. To stop deliveries, disable the webhook or clear the callback URLs for the domain.'
        ].join('\n')
      }),
      finish: async ctx => {
        const saved = registration.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError(
            'Enter the domain webhook signing secret from Enginemailer.'
          );
        return { webhookRegistrationPayload: saved.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `enginemailer_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-signature');
      const timestamp = request.headers.get('x-timestamp');
      if (!signature || !timestamp) return skip('signature_missing', 401);
      if (!/^sha256=[A-Za-z0-9+/]{43}=$/.test(signature) || !/^\d{1,12}$/.test(timestamp))
        return skip('signature_malformed', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const body = Buffer.from(await request.arrayBuffer());
      const secret = saved.data.webhookSigningSecret;
      // The secret is scoped to the verified domain. Not every event has a sender
      // or explicit domain in the body, so the verified key identifies the source.
      if (
        !verifyHmacSignature({
          secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), body]),
          digest: 'base64',
          prefix: 'sha256=',
          signature
        })
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        // The signing reference shows raw JSON even though it lists a form media type.
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(json);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const name = parsed.data.event === 'bounced' ? 'bounce' : parsed.data.event;
      const event = definitions.find(([kind]) => kind === name);
      if (!event) return skip('event_unsupported', 200);
      const data = details.safeParse(parsed.data.details);
      if (!data.success) return skip('event_invalid', 400);
      const fields = data.data;
      const campaignTxId = fields.CampaignTxID ?? fields.campaigntxid;
      const message = fields.txid ?? campaignTxId ?? fields.autorespondertxid;
      const messageKind =
        fields.txid !== undefined
          ? 'transactional'
          : campaignTxId !== undefined
            ? 'campaign'
            : 'autoresponder';
      const occurredAt = fields[event[3]];
      if (message === undefined || typeof occurredAt !== 'string' || !occurredAt)
        return skip('event_invalid', 400);
      const messageId = String(message);
      const id = createHash('sha256')
        .update(
          JSON.stringify([
            name,
            messageKind,
            messageId,
            fields.email,
            occurredAt,
            fields.url ?? null
          ])
        )
        .digest('hex');
      const payload = {
        id,
        event: name,
        messageId,
        messageKind,
        email: fields.email,
        occurredAt,
        ...(fields.campaignid !== undefined && { campaignId: String(fields.campaignid) }),
        details: fields
      };
      return {
        events: [{ payload, matchers: [matcher(secret)], idempotencyKey: id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const secret = signingSecret.safeParse(ctx.auth.webhookSigningSecret);
    return secret.success ? [matcher(secret.data)] : [];
  })
  .build();

export const emailTriggers = definitions.map(([event, key, name]) => {
  const schema = eventSchema.extend({ event: z.literal(event) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(emailEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['messageId', 'campaignId', 'messageKind'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: `email.${event === 'bounce' ? 'bounced' : event === 'spam-complaint' ? 'spam_complaint' : event}`,
      id: input.id,
      output: input
    }))
    .build();
});
