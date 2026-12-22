import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1);
const target = z.object({ channelId: id });
const registration = target.extend({
  webhookId: id,
  secret: z.string().min(32),
  credential: z.string()
});
const channelPage = z.object({
  data: z.array(z.looseObject({ id, name: z.string().nullish().catch(undefined) })),
  pagination: z.object({ total: z.number() }).optional()
});
const webhookPage = z.object({
  data: z.array(z.looseObject({ id })),
  pagination: z.object({ total: z.number() })
});
const eventSchema = z.looseObject({ id, channelId: id });
const text = z.string().nullish().catch(undefined);
const record = z.looseObject({}).nullish().catch(undefined);
const output = z.object({
  messageId: z.string(),
  channelId: z.string(),
  chatId: z.string().optional(),
  text: z.string().optional(),
  attachments: z.array(z.unknown()).optional(),
  handleType: z.string().optional(),
  handle: z.string().optional(),
  contactId: z.string().optional(),
  contactFirstName: z.string().optional(),
  contactLastName: z.string().optional(),
  channelName: z.string().optional(),
  sentAt: z.string().optional()
});

const identifier = (channelId: string) => `heyy:channel:${channelId}`;
const client = (auth: { token: string }) => new Client({ token: auth.token });

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Message Events',
  description: 'Inbound messages on connected channels.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const token = ctx.input.pageToken;
        if (token !== null && !/^\d{1,3}$/.test(token))
          throw createApiServiceError('Invalid Heyy channel page token.');
        const page = Number(token ?? 0);
        const result = parseWithServiceError(
          channelPage,
          await client(ctx.auth).searchChannels(page),
          'Heyy returned an invalid channel list.'
        );
        const more =
          result.data.length > 0 && (page + 1) * 100 < (result.pagination?.total ?? 0);
        return {
          targets: result.data.map(channel => ({
            name: channel.name || channel.id,
            webhookTargetIdentifier: identifier(channel.id),
            webhookTargetPayload: { channelId: channel.id },
            metadata: { channelId: channel.id },
            targetOwnership: 'single_user' as const
          })),
          nextPageToken: more ? String(page + 1) : null
        };
      },
      webhookRegister: async ctx => {
        const { channelId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Heyy channel target.'
        );
        if (
          ctx.input.webhookTargetIdentifier !== identifier(channelId) ||
          !ctx.input.webhookUrl.startsWith('https://')
        )
          throw createApiServiceError('Invalid Heyy channel target or webhook URL.');
        const secret = randomBytes(32).toString('hex');
        const url = new URL(ctx.input.webhookUrl);
        url.searchParams.set('secret', secret);
        const created = parseWithServiceError(
          z.object({ id }),
          await client(ctx.auth).createApiWebhook(url.toString(), channelId),
          'Heyy did not return the created webhook.'
        );
        return {
          webhookRegistrationIdentifier: created.id,
          webhookRegistrationPayload: {
            channelId,
            webhookId: created.id,
            secret,
            credential: seenEntryKey(ctx.auth.token)
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Heyy webhook registration.'
        );
        const api = client(ctx.auth);
        for (let page = 0; page < 20; page++) {
          const result = parseWithServiceError(
            webhookPage,
            await api.searchApiWebhooks(page),
            'Heyy returned an invalid webhook list.'
          );
          if (result.data.some(hook => hook.id === saved.webhookId)) {
            await api.deleteApiWebhook(saved.webhookId);
            return;
          }
          if ((page + 1) * 100 >= result.pagination.total) {
            // Absence proves removal only for the key that created the webhook.
            if (saved.credential === seenEntryKey(ctx.auth.token)) return;
            break;
          }
        }
        throw createApiServiceError('Heyy webhook removal could not be confirmed.');
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `heyy_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      if (
        !timingSafeStringEqual(
          saved.data.secret,
          new URL(request.url).searchParams.get('secret')
        )
      )
        return skip('secret_invalid', 401);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = z.object({ event: z.string(), data: z.unknown() }).safeParse(body);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (envelope.data.event !== 'message.received') return skip('event_unsupported', 200);
      const message = eventSchema.safeParse(envelope.data.data);
      if (!message.success) return skip('message_invalid', 400);
      if (message.data.channelId !== saved.data.channelId)
        return skip('channel_mismatch', 403);
      return {
        // Automatic registrations route by target subscription.
        events: [{ payload: message.data, matchers: [], idempotencyKey: message.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const messageReceived = SlateTrigger.create(spec, {
  key: 'message_received',
  name: 'Message Received',
  description: 'A new inbound message arrived on a connected channel.'
})
  .triggerGroup(messageEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['channelId', 'chatId', 'contactId', 'handleType'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => {
    const value = (source: Record<string, unknown> | null | undefined, key: string) =>
      text.parse(source?.[key]) ?? undefined;
    const content = record.parse(input.content);
    const chat = record.parse(input.chat);
    const handle = record.parse(input.handle);
    const contact = record.parse(input.contact);
    const channel = record.parse(input.channel);
    return {
      type: 'message.received',
      id: input.id,
      output: {
        messageId: input.id,
        channelId: input.channelId,
        chatId: value(input, 'chatId') ?? value(chat, 'id'),
        text: value(content, 'body'),
        attachments: Array.isArray(content?.attachments) ? content.attachments : undefined,
        handleType: value(handle, 'type'),
        handle: value(handle, 'value'),
        contactId: value(contact, 'id'),
        contactFirstName: value(contact, 'firstName'),
        contactLastName: value(contact, 'lastName'),
        channelName: value(channel, 'name'),
        sentAt: value(input, 'timestamp') ?? value(input, 'createdAt')
      }
    };
  })
  .build();
