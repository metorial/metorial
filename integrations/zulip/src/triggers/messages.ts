import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client, normalizeServerUrl } from '../lib/client';
import { spec } from '../spec';

const rowSchema = z.object({
  id: z.number().int(),
  type: z.string(),
  sender_id: z.number().int(),
  sender_email: z.string(),
  sender_full_name: z.string().nullish(),
  content: z.string(),
  subject: z.string().nullish(),
  stream_id: z.number().nullish(),
  display_recipient: z.unknown().optional(),
  timestamp: z.number()
});
const pageSchema = z.object({ messages: z.array(rowSchema), found_newest: z.boolean() });
const outputSchema = z.object({
  messageId: z.number(),
  messageType: z.string().describe('Channel ("stream") or direct ("private") message'),
  senderId: z.number(),
  senderEmail: z.string(),
  senderName: z.string().nullable(),
  isOwnMessage: z.boolean().describe('Whether the connected account sent the message'),
  channelId: z.number().nullable(),
  channelName: z.string().nullable(),
  topic: z.string().nullable(),
  content: z.string(),
  sentAt: z.string()
});
const stateSchema = z.object({ connection: z.string(), lastId: z.number().int() });

const connectionKey = (auth: { serverUrl: string; email: string }) =>
  seenEntryKey(`${normalizeServerUrl(auth.serverUrl)}|${auth.email.toLowerCase()}`);

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Message Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: connectionKey(ctx.auth) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const connection = connectionKey(ctx.auth);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Zulip message checkpoint is invalid.'
            );
      // A changed account or server starts a new baseline; old message IDs do not apply.
      const state = saved?.connection === connection ? saved : null;
      const client = new Client(ctx.auth);
      const read = async (params: Parameters<Client['getMessages']>[0]) =>
        parseWithServiceError(
          pageSchema,
          await client.getMessages(params),
          'Zulip returned an invalid message list.'
        );
      if (!state) {
        const newest = await read({ anchor: 'newest', numBefore: 1, numAfter: 0 });
        return {
          events: [],
          updatedState: {
            connection,
            lastId: Math.max(0, ...newest.messages.map(message => message.id))
          }
        };
      }

      // sender_email is the Zulip API email, a user{id}@host placeholder when email
      // visibility is restricted, so it can differ from the sign-in email. Compare IDs.
      // https://zulip.com/api/get-own-user
      const ownUser = parseWithServiceError(
        z.object({ user_id: z.number().int() }),
        await client.getOwnUser(),
        'Zulip returned an invalid account profile.'
      );

      let lastId = state.lastId;
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      // Message IDs only increase, so a backlog beyond the page bound continues next poll.
      for (let page = 0; page < 5; page++) {
        const response = await read({
          anchor: lastId,
          includeAnchor: false,
          numBefore: 0,
          numAfter: 1000,
          applyMarkdown: false
        });
        for (const row of response.messages) {
          if (row.id <= lastId) continue;
          lastId = row.id;
          const channel = row.type === 'stream';
          events.push({
            idempotencyKey: `${connection}:${row.id}`,
            payload: {
              messageId: row.id,
              messageType: row.type,
              senderId: row.sender_id,
              senderEmail: row.sender_email,
              senderName: row.sender_full_name ?? null,
              isOwnMessage: row.sender_id === ownUser.user_id,
              channelId: row.stream_id ?? null,
              channelName:
                channel && typeof row.display_recipient === 'string'
                  ? row.display_recipient
                  : null,
              topic: channel ? (row.subject ?? null) : null,
              content: row.content,
              sentAt: new Date(row.timestamp * 1000).toISOString()
            }
          });
        }
        if (response.found_newest || response.messages.length === 0) break;
      }
      return { events, updatedState: { connection, lastId } };
    }
  })
  .build();

export const newMessage = SlateTrigger.create(spec, {
  key: 'new_message',
  name: 'New Message'
})
  .triggerGroup(messageEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['messageType', 'channelId', 'topic', 'senderEmail', 'isOwnMessage'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'message.created',
    id: String(input.messageId),
    output: input
  }))
  .build();
