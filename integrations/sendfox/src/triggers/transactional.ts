import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let eventType = z.enum(['sent', 'delivered', 'delayed', 'bounced', 'complained', 'failed']);
let eventNames: Record<z.infer<typeof eventType>, string> = {
  sent: 'Transactional Email Sent',
  delivered: 'Transactional Email Delivered',
  delayed: 'Transactional Email Delayed',
  bounced: 'Transactional Email Bounced',
  complained: 'Transactional Email Complaint',
  failed: 'Transactional Email Failed'
};

let accountId = z.number().int().positive();
let messageId = z.string().regex(/^tm_[a-f0-9]{24}$/);
let timestamp = z.iso.datetime({ offset: true });
let registration = z.object({
  accountId: accountId.describe(
    'Numeric account ID from Get Account for the same SendFox account.'
  ),
  signingSecret: z
    .string()
    .trim()
    .regex(/^whsec_\S+$/)
    .describe('Signing secret from Transactional → Webhooks, including the whsec_ prefix.')
});
let envelope = z.object({ id: z.string().min(1), event: z.string().min(1) });
let emailEvent = envelope.extend({
  event: eventType,
  occurred_at: timestamp,
  data: z.object({
    message: z.object({ id: messageId }),
    recipient: z.string().min(1),
    status: z.string().nullish(),
    reason: z.string().nullish()
  })
});
// GET /transactional/emails/{id}: the authenticated account's exact message
// and its timeline. The timeline does not document a recipient on each row.
let ownedMessage = z.object({
  id: messageId,
  status: z.string().min(1),
  to: z.array(z.string()),
  cc: z.array(z.string()).nullish(),
  bcc: z.array(z.string()).nullish(),
  subject: z.string(),
  mode: z.enum(['live', 'test']).optional(),
  tag: z.string().nullish(),
  events: z.array(
    z.object({
      event: z.string(),
      occurred_at: timestamp,
      status: z.string().nullish(),
      reason: z.string().nullish()
    })
  )
});
let output = z.object({
  deliveryId: z.string(),
  messageId: z.string(),
  recipient: z.string(),
  subject: z.string(),
  mode: z.enum(['live', 'test']).nullable(),
  tag: z.string().nullable(),
  messageStatus: z.string(),
  serverStatus: z.string().nullable(),
  reason: z.string().nullable(),
  occurredAt: z.string()
});
let matcher = (accountId: number) => ({ accountId });

export let transactionalEvents = triggerGroup(spec, {
  key: 'transactional_email',
  name: 'Transactional Email Events',
  description:
    'Receives SendFox delivery updates for transactional messages, including sandbox events.',
  eventSchema: emailEvent
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Connect the SendFox account that sends the email using a credential with account identity and transactional email read access. Enter the numeric `userId` from Get Account (`id` if you use `GET https://api.sendfox.com/me`).',
          '2. In **Transactional → Webhooks**, configure the URL below, choose the native SendFox format, and select the events you want to receive.',
          '',
          `\`${ctx.input.webhookUrl}\``,
          '',
          '3. Copy the full **Signing secret** shown by SendFox and enter it here. The receiver rejects requests until setup is complete; finish this setup before testing the endpoint.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          ctx.input.userWebhookRegistrationPayload,
          'Enter a positive SendFox account ID and the full whsec_ signing secret.'
        )
      })
    },
    process: async ctx => {
      let reject = (reason: string, status: number, body: string) => {
        ctx.warn({ message: 'SendFox webhook skipped', reason });
        return skipWebhook(`sendfox_webhook_${reason}`, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      let { request, webhookRegistrationPayload } = ctx.input;
      let saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500, 'Invalid webhook setup.');
      if (request.method !== 'POST') return reject('method_invalid', 405, 'Use POST.');

      let signed = request.headers
        .get('x-sendfox-signature')
        ?.match(/^t=([0-9]{1,12}),v1=([a-f0-9]{64})$/);
      let signedAt = signed?.[1];
      let signature = signed?.[2];
      if (!signedAt || !signature)
        return reject('signature_invalid', 401, 'Invalid signature header.');
      if (Math.abs(Date.now() / 1000 - Number(signedAt)) > 300)
        return reject(
          'timestamp_stale',
          401,
          'Signature timestamp is outside the five-minute window.'
        );
      let raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: Buffer.concat([Buffer.from(`${signedAt}.`), raw]),
          digest: 'hex',
          signature
        })
      )
        return reject('signature_invalid', 401, 'Invalid signature.');

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400, 'Invalid JSON body.');
      }
      let header = envelope.safeParse(body);
      if (!header.success) return reject('envelope_invalid', 400, 'Invalid SendFox event.');
      if (
        request.headers.get('x-sendfox-delivery') !== header.data.id ||
        request.headers.get('x-sendfox-event') !== header.data.event
      )
        return reject(
          'identity_mismatch',
          403,
          'Delivery headers do not match the signed event.'
        );
      if (!eventType.safeParse(header.data.event).success)
        return reject('event_unsupported', 200, '');
      let parsed = emailEvent.safeParse(body);
      if (!parsed.success)
        return reject('envelope_invalid', 400, 'Invalid transactional email event.');

      // The saved account ID is a routing hint; mapping verifies ownership
      // under the receiving connection before exposing a delivery.
      return {
        events: [
          {
            payload: parsed.data,
            matchers: [matcher(saved.data.accountId)],
            idempotencyKey: parsed.data.id
          }
        ],
        response: { status: 204 }
      };
    }
  })
  .routingMatchers(async ctx => {
    let user = await new Client({ token: ctx.auth.token }).getMe();
    return [
      matcher(
        parseWithServiceError(accountId, user?.id, 'SendFox did not return an account ID.')
      )
    ];
  })
  .build();

export let transactionalTriggers = eventType.options.map(event =>
  SlateTrigger.create(spec, { key: `transactional_email_${event}`, name: eventNames[event] })
    .triggerGroup(transactionalEvents)
    .input(emailEvent.extend({ event: z.literal(event) }))
    .output(output)
    .eventAttributes(['messageId', 'mode', 'tag'])
    .matches(payload => emailEvent.safeParse(payload).data?.event === event)
    .map(async ({ auth, input }) => {
      let client = new Client({ token: auth.token });
      let delivery = input.data;
      let message = parseWithServiceError(
        ownedMessage,
        await client.getTransactionalEmail(delivery.message.id),
        'SendFox did not return verifiable details for the transactional email.'
      );
      let recipient = [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])].find(
        address => address === delivery.recipient
      );
      let occurredAt = Date.parse(input.occurred_at);
      let matched = message.events.find(
        row =>
          row.event === input.event &&
          Date.parse(row.occurred_at) === occurredAt &&
          (row.status ?? null) === (delivery.status ?? null) &&
          (row.reason ?? null) === (delivery.reason ?? null)
      );
      if (message.id !== delivery.message.id || !recipient || !matched)
        throw createApiServiceError(
          'The SendFox delivery could not be verified against a message and its timeline in the connected account.',
          { reason: 'sendfox_transactional_ownership_unverified' }
        );
      return {
        type: `transactional_email.${event}`,
        id: input.id,
        output: {
          deliveryId: input.id,
          messageId: message.id,
          recipient,
          subject: message.subject,
          mode: message.mode ?? null,
          tag: message.tag ?? null,
          messageStatus: message.status,
          serverStatus: matched.status ?? null,
          reason: matched.reason ?? null,
          occurredAt: matched.occurred_at
        }
      };
    })
    .build()
);
