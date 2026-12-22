import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const segment = z
  .string()
  .min(1)
  .refine(value => value !== '.' && value !== '..');
const selectionSchema = z.object({
  botUserId: segment
    .refine(value => value.length <= 80)
    .describe('Bot user ID returned by list_bots.'),
  channelUrl: segment
    .refine(value => value.length <= 2048)
    .describe('Joined channel URL returned by list_bot_channels.')
});
const id = z.number().int().positive();
const time = z.number().int().nonnegative();
const user = z.looseObject({ user_id: z.string() });
const messageSchema = z.looseObject({
  message_id: id,
  channel_url: z.string(),
  type: z.string(),
  message: z.string().nullish(),
  created_at: time,
  user: user.nullish(),
  mentioned_users: z.array(user).nullish()
});
const responseSchema = z.object({ messages: z.array(messageSchema).max(200) });
const eventSchema = selectionSchema.extend({
  applicationId: z.string(),
  direction: z.enum(['sent', 'received']),
  message: messageSchema
});
const checkpointSchema = z.object({ target: z.string(), before: time });
const eventKey = (event: z.output<typeof eventSchema>) =>
  JSON.stringify([
    event.applicationId,
    event.botUserId,
    event.channelUrl,
    event.message.message_id
  ]);

export const botMessageEvents = triggerGroup(spec, {
  key: 'bot_message_events',
  name: 'Sendbird Bot Message Events',
  description:
    'New messages sent by a bot or addressed to it in a selected joined group channel.',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = selectionSchema.safeParse(ctx.input.selection);
      const applicationId = ctx.auth.applicationId ?? ctx.config.applicationId;
      if (!selected.success || typeof applicationId !== 'string') {
        throw createApiServiceError(
          'Select a Sendbird bot and joined channel and check the application ID.'
        );
      }
      const { botUserId, channelUrl } = selected.data;
      const target = JSON.stringify([applicationId, botUserId, channelUrl]);
      const now = Date.now();
      const saved = checkpointSchema.safeParse(ctx.input.state ?? { target, before: now });
      if (!saved.success || saved.data.target !== target) {
        throw createApiServiceError(
          'The Sendbird bot message checkpoint does not match the selected bot and channel.'
        );
      }
      const client = new Client({ token: ctx.auth.token, applicationId });
      const [bot, joined] = await Promise.all([
        client.getBot(botUserId),
        client.isBotChannelJoined(botUserId, channelUrl)
      ]);
      if (bot.bot.bot_userid !== botUserId || !joined) {
        throw createApiServiceError(
          'The selected Sendbird bot has not joined this group channel.'
        );
      }
      const before = now - 30_000;
      if (before <= saved.data.before) return { events: [], updatedState: saved.data };
      const events: { idempotencyKey: string; payload: z.output<typeof eventSchema> }[] = [];
      const ids = new Set<number>();
      let anchor: { ts: number } | { id: number } = { ts: before };
      let previousTime = before;
      for (let page = 0; page < 10; page++) {
        const response = responseSchema.safeParse(
          await client.listBotTriggerHistory(channelUrl, anchor)
        );
        if (!response.success)
          throw createApiServiceError('Sendbird returned an invalid bot channel history.');
        for (const message of response.data.messages) {
          if (
            message.channel_url !== channelUrl ||
            message.created_at > previousTime ||
            message.created_at >= before ||
            ids.has(message.message_id)
          ) {
            throw createApiServiceError(
              'Sendbird returned an inconsistent bot channel history page.'
            );
          }
          previousTime = message.created_at;
          ids.add(message.message_id);
          const senderId = message.user?.user_id;
          if (message.created_at < saved.data.before || !senderId) continue;
          const sent = senderId === botUserId;
          const addressed =
            bot.is_privacy_mode === false ||
            message.message?.startsWith('/') ||
            message.mentioned_users?.some(user => user.user_id === botUserId);
          if (!sent && !addressed) continue;
          const payload = {
            ...selected.data,
            applicationId,
            direction: sent ? ('sent' as const) : ('received' as const),
            message
          };
          events.push({ idempotencyKey: eventKey(payload), payload });
        }
        const last = response.data.messages.at(-1);
        if (
          !last ||
          response.data.messages.length < 200 ||
          last.created_at < saved.data.before
        ) {
          return { events: events.reverse(), updatedState: { target, before } };
        }
        anchor = { id: last.message_id };
      }
      throw createApiServiceError(
        'Sendbird bot message polling exceeded ten pages; the checkpoint was not advanced.'
      );
    }
  })
  .routingMatchers(async ctx => {
    const applicationId = ctx.auth.applicationId ?? ctx.config.applicationId;
    return typeof applicationId === 'string' ? [{ applicationId }] : [];
  })
  .build();

export const botMessageTriggers = (['received', 'sent'] as const).map(direction =>
  SlateTrigger.create(spec, {
    key: `bot_message_${direction}`,
    name: direction === 'sent' ? 'Bot Message Sent' : 'Bot Message Received'
  })
    .triggerGroup(botMessageEvents)
    .input(eventSchema)
    .output(
      eventSchema.extend({ messageId: id, sentAt: time, senderId: z.string().optional() })
    )
    .eventAttributes(['applicationId', 'channelUrl', 'botUserId', 'messageId', 'senderId'])
    .matches(value => {
      const result = eventSchema.safeParse(value);
      return result.success && result.data.direction === direction;
    })
    .map(async ({ input }) => ({
      type: `bot.message.${direction}`,
      id: eventKey(input),
      output: {
        ...input,
        messageId: input.message.message_id,
        sentAt: input.message.created_at,
        senderId: input.message.user?.user_id
      }
    }))
    .build()
);
