import { createHash } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { ChatworkClient } from '../lib/client';
import { spec } from '../spec';

const accountId = z.number().int().positive();
const messageFields = z.object({
  room_id: z.number().int().positive(),
  message_id: z.string().min(1),
  body: z.string(),
  send_time: z.number().int().nonnegative(),
  update_time: z.number().int().nonnegative()
});
const message = messageFields.extend({ account_id: accountId });
const mention = messageFields.extend({ from_account_id: accountId, to_account_id: accountId });
const config = z.object({
  settingId: z.string().trim().min(1).describe('Webhook settings ID from Chatwork.'),
  webhookToken: z
    .string()
    .trim()
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
    .min(4)
    .describe('Webhook token from the Chatwork webhook edit screen, not the API token.'),
  accountId: accountId.describe(
    'Your numeric Chatwork account ID, not your Chatwork username.'
  )
});
const envelope = z.object({
  webhook_setting_id: z.string().min(1),
  webhook_event_type: z.string().min(1),
  webhook_event_time: z.number().int().positive(),
  webhook_event: z.record(z.string(), z.unknown())
});
const output = z.object({
  roomId: messageFields.shape.room_id,
  messageId: messageFields.shape.message_id,
  fromAccountId: accountId,
  toAccountId: accountId.optional(),
  body: z.string(),
  sentAt: messageFields.shape.send_time,
  updatedAt: messageFields.shape.update_time,
  eventTime: envelope.shape.webhook_event_time
});
const kind = z.enum(['message_created', 'message_updated', 'mention_to_me']);
const eventSchema = output.extend({ kind, eventId: z.string().min(1) });
const matcher = (chatworkAccountId: number) => ({ chatworkAccountId });
const response = { status: 200, body: '' };
const reject = (reason: string, status: number) =>
  skipWebhook(`chatwork_webhook_${reason}`, {
    status,
    body: '',
    ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
  });

// https://developer.chatwork.com/docs/webhook
export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Chatwork Message Events',
  description: 'Receives new messages, edits, and mentions from a Chatwork webhook.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: config,
      fullConfigSchema: config,
      setup: async ({ input }) => ({
        webhookSetupDocument: [
          '1. In Chatwork, open your user menu → **API Settings** → **Webhooks** → **Create**.',
          `2. Enter \`${input.webhookUrl}\`. Choose **Room Events** for message creation and/or edits in one room, or **Account Events** for mentions of your account.`,
          '3. Each room and the Account Events option need separate webhook settings and separate callback setup. Chatwork allows five settings per account. Leave this webhook disabled during setup; if it is enabled when created, disable it from its edit screen.',
          '4. Copy the webhook settings ID and webhook token. Find your account ID under **Preferences → About Chatwork**. Use the same account as your connection.',
          '5. Save those values here first. The receiver rejects deliveries until setup is complete. Then enable the webhook in Chatwork.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          config,
          input.userWebhookRegistrationPayload,
          'Enter a Chatwork webhook settings ID, Base64 webhook token, and numeric account ID.'
        )
      })
    },
    process: async ({ input: { request, webhookRegistrationPayload } }) => {
      const saved = config.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);

      const header = request.headers.get('x-chatworkwebhooksignature');
      const query = new URL(request.url).searchParams.getAll('chatwork_webhook_signature');
      const signature = header ?? query[0];
      if (!signature) return reject('signature_missing', 401);
      if (
        !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
        query.length > 1 ||
        (header !== null && query.length === 1 && header !== query[0])
      )
        return reject('signature_invalid', 401);

      const bytes = new Uint8Array(await request.arrayBuffer());
      const secret = Buffer.from(saved.data.webhookToken, 'base64');
      if (!verifyHmacSignature({ secret, signature, payload: bytes, digest: 'base64' }))
        return reject('signature_invalid', 401);

      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('body_invalid', 400);
      }

      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const data = parsed.data;
      if (data.webhook_setting_id !== saved.data.settingId)
        return reject('settings_mismatch', 403);
      // The event time is signed. Chatwork has no retries or documented replay window.
      if (Math.abs(Date.now() / 1000 - data.webhook_event_time) > 300)
        return reject('timestamp_stale', 401);

      const selected = kind.safeParse(data.webhook_event_type);
      if (!selected.success)
        return skipWebhook('chatwork_webhook_event_unsupported', response);
      const type = selected.data;
      const fields = messageFields.safeParse(data.webhook_event);
      if (!fields.success) return reject('event_invalid', 400);
      let fromAccountId: number;
      let toAccountId: number | undefined;
      if (type === 'mention_to_me') {
        const event = mention.safeParse(data.webhook_event);
        if (!event.success) return reject('event_invalid', 400);
        if (event.data.to_account_id !== saved.data.accountId)
          return reject('account_mismatch', 403);
        fromAccountId = event.data.from_account_id;
        toAccountId = event.data.to_account_id;
      } else {
        const event = message.safeParse(data.webhook_event);
        if (!event.success) return reject('event_invalid', 400);
        fromAccountId = event.data.account_id;
      }
      const { room_id, message_id, body, send_time, update_time } = fields.data;
      // No delivery ID. The signed body fingerprint distinguishes different edits,
      // including edits made within the same second.
      const eventId = createHash('sha256').update(bytes).digest('hex');
      return {
        response,
        events: [
          {
            idempotencyKey: eventId,
            matchers: [matcher(saved.data.accountId)],
            payload: {
              kind: type,
              eventId,
              roomId: room_id,
              messageId: message_id,
              fromAccountId,
              toAccountId,
              body,
              sentAt: send_time,
              updatedAt: update_time,
              eventTime: data.webhook_event_time
            }
          }
        ]
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const profile = await new ChatworkClient(auth.token, auth.authType).getMe();
    return [
      matcher(
        parseWithServiceError(
          accountId,
          profile.account_id,
          'Chatwork returned an invalid account ID.'
        )
      )
    ];
  })
  .build();

const messageTrigger = (
  key: z.infer<typeof kind>,
  name: string,
  type: string,
  description: string
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(messageEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['roomId', 'fromAccountId', 'toAccountId'])
    .matches(value => eventSchema.safeParse(value).data?.kind === key)
    .map(async ({ input: { eventId, kind: _kind, ...data } }) => ({
      type,
      id: eventId,
      output: data
    }))
    .build();

export const messageCreated = messageTrigger(
  'message_created',
  'Message Created',
  'message.created',
  'A new message was posted in a watched room.'
);
export const messageUpdated = messageTrigger(
  'message_updated',
  'Message Updated',
  'message.updated',
  'A message was edited in a watched room.'
);
export const mentionToMe = messageTrigger(
  'mention_to_me',
  'Mention To Me',
  'message.mentioned',
  'The connected account was mentioned.'
);
