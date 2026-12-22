import {
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const userConfig = z.object({
  token: z.string().trim().min(1).describe('The API token that the connection uses.'),
  phoneNumber: z
    .string()
    .regex(/^\d+$/)
    .describe('The linked account phone number, with country code and digits only.')
});
const registration = z.object({ tokenKey: z.string().min(1), phoneNumber: z.string() });
const eventSchema = z.object({
  accountPhoneNumber: z.string(),
  messageId: z.string(),
  type: z.string().optional(),
  sentAt: z.string().optional(),
  senderPhoneNumber: z.string().optional(),
  senderName: z.string().optional(),
  senderType: z.string().optional(),
  text: z.string().optional(),
  caption: z.string().optional(),
  mediaUrl: z.string().optional(),
  mimeType: z.string().optional(),
  contactName: z.string().optional(),
  vcard: z.string().optional(),
  placeName: z.string().optional(),
  latitude: z.string().optional(),
  longitude: z.string().optional()
});
const tokenKey = (token: string) => seenEntryKey(`waboxapp:${token}`);
const matcher = (token: string, phoneNumber: string) => ({ tokenKey: token, phoneNumber });

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Message Events',
  description: 'Messages received by the linked WhatsApp account.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. Finish this setup first by entering the API token and linked phone number of the connection.',
            `2. In your Waboxapp dashboard, set the web hook URL of that account to: \`${input.webhookUrl}\``,
            '3. An account has one web hook URL, so this replaces any URL set before.',
            'If you replace the API token of the connection, run this setup again.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        const { token, phoneNumber } = parseWithServiceError(
          userConfig,
          input.userWebhookRegistrationPayload,
          'Enter the Waboxapp API token and the linked phone number.'
        );
        return {
          webhookRegistrationPayload: { tokenKey: tokenKey(token), phoneNumber }
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `waboxapp_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const form = new URLSearchParams(await request.text());
      const token = form.get('token');
      if (!token || !timingSafeStringEqual(saved.data.tokenKey, tokenKey(token)))
        return skip('token_invalid', 401);
      if (form.get('uid') !== saved.data.phoneNumber) return skip('account_mismatch', 403);
      if (form.get('event') !== 'message' || form.get('message[dir]') !== 'i')
        return skip('event_unsupported', 200);
      const messageId = form.get('message[uid]');
      if (!messageId) return skip('message_invalid', 400);
      const value = (key: string) => form.get(key) || undefined;
      const body = (key: string) => value(`message[body][${key}]`);
      const dtm = Number(value('message[dtm]')) * 1000;
      return {
        events: [
          {
            payload: {
              accountPhoneNumber: saved.data.phoneNumber,
              messageId,
              type: value('message[type]'),
              sentAt: dtm > 0 && dtm < 8.64e15 ? new Date(dtm).toISOString() : undefined,
              senderPhoneNumber: value('contact[uid]'),
              senderName: value('contact[name]'),
              senderType: value('contact[type]'),
              text: body('text'),
              caption: body('caption'),
              mediaUrl: body('url'),
              mimeType: body('mimetype'),
              contactName: body('contact'),
              vcard: body('vcard'),
              placeName: body('name'),
              latitude: body('lat'),
              longitude: body('lng')
            },
            matchers: [matcher(saved.data.tokenKey, saved.data.phoneNumber)],
            idempotencyKey: `${saved.data.phoneNumber}:${messageId}`
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [matcher(tokenKey(auth.token), auth.phoneNumber)])
  .build();

export const messageReceived = SlateTrigger.create(spec, {
  key: 'message_received',
  name: 'Message Received',
  description: 'The linked WhatsApp account received a new message.'
})
  .triggerGroup(messageEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['senderPhoneNumber', 'senderType', 'type'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'message.received',
    id: `${input.accountPhoneNumber}:${input.messageId}`,
    output: input
  }))
  .build();
