import { assertNewPageToken, createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { SendbirdChatClient } from '../lib/client';
import { spec } from '../spec';

const channelType = z.enum(['group_channels', 'open_channels']);
const channelSelection = z.object({ channelType });
const messageSelection = channelSelection.extend({
  channelUrl: z
    .string()
    .min(1)
    .max(2048)
    .refine(value => value !== '.' && value !== '..')
    .describe('Channel URL returned by list_group_channels or list_open_channels.')
});
const channelSchema = z.looseObject({
  channel_url: z.string().min(1),
  name: z.string(),
  created_at: z.number().int().nonnegative()
});
const messageSchema = z.looseObject({
  message_id: z.number().int().positive(),
  channel_url: z.string().min(1),
  created_at: z.number().int().nonnegative(),
  type: z.string(),
  message: z.string().nullish(),
  user: z.looseObject({ user_id: z.string() }).nullish()
});
const channelEvent = z.object({
  applicationId: z.string(),
  channelType,
  channel: channelSchema
});
const messageEvent = z.object({
  applicationId: z.string(),
  channelType,
  message: messageSchema
});
const checkpoint = z.object({ target: z.string(), through: z.number().int().nonnegative() });
const channelPage = z.object({
  channels: z.array(channelSchema).max(100),
  next: z.string().nullish()
});
const messagePage = z.object({ messages: z.array(messageSchema).max(200) });
const parse = <T extends z.ZodType>(schema: T, value: unknown, label: string): z.output<T> => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw createApiServiceError(`Invalid Sendbird ${label}.`);
  return parsed.data;
};
const checkpointFor = (state: unknown, target: string, initialThrough: number) => {
  if (state == null) return { target, through: initialThrough };
  const saved = parse(checkpoint, state, 'event checkpoint');
  if (saved.target !== target)
    throw createApiServiceError('The Sendbird event target changed.');
  return saved;
};
const channelKey = (event: z.output<typeof channelEvent>) =>
  JSON.stringify([
    event.applicationId,
    event.channelType,
    event.channel.channel_url,
    event.channel.created_at
  ]);
const messageKey = (event: z.output<typeof messageEvent>) =>
  JSON.stringify([
    event.applicationId,
    event.channelType,
    event.message.channel_url,
    event.message.message_id
  ]);

export const channelEvents = triggerGroup(spec, {
  key: 'channel_events',
  name: 'Sendbird Channel Events',
  description: 'New channels of the selected type in the connected Chat application.',
  eventSchema: channelEvent,
  selectionSchema: channelSelection
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { applicationId } = ctx.config;
      const selection = parse(channelSelection, ctx.input.selection, 'channel selection');
      const client = new SendbirdChatClient({ ...ctx.auth, applicationId });
      // Channel timestamps have one-second precision. Hold the upper bound back
      // to avoid advancing past channels which have not become visible yet.
      const through = Math.floor((Date.now() - 30_000) / 1000);
      const target = JSON.stringify([applicationId, selection.channelType]);
      const saved = checkpointFor(ctx.input.state, target, Math.floor(Date.now() / 1000));
      const events = new Map<string, z.output<typeof channelEvent>>();
      if (through <= saved.through) return { events: [], updatedState: saved };
      const openChannels = selection.channelType === 'open_channels';
      let token: string | undefined;
      let previousOpenChannelTime = Number.POSITIVE_INFINITY;
      const seen = new Set<string>();
      for (let page = 0; page < 10; page++) {
        const result = parse(
          channelPage,
          selection.channelType === 'group_channels'
            ? await client.listGroupChannels({
                token,
                limit: 100,
                showEmpty: true,
                createdAfter: saved.through * 1000,
                createdBefore: (through + 1) * 1000
              })
            : await client.listOpenChannels({ token, limit: 100 }),
          'channel page'
        );
        if (result.next) {
          assertNewPageToken(seen, result.next, () =>
            createApiServiceError('Sendbird repeated a channel page token.')
          );
        }
        for (const channel of result.channels) {
          if (openChannels) {
            if (channel.created_at > previousOpenChannelTime) {
              throw createApiServiceError(
                'Sendbird returned open channels out of descending creation order.'
              );
            }
            previousOpenChannelTime = channel.created_at;
          }
          if (channel.created_at <= saved.through || channel.created_at > through) continue;
          const event = { applicationId, channelType: selection.channelType, channel };
          events.set(channelKey(event), event);
        }
        // Open channels are newest-created-first. Validate the entire page
        // before inferring that all later rows are at or before the checkpoint.
        if (!result.next || (openChannels && previousOpenChannelTime <= saved.through)) {
          return {
            events: [...events].map(([idempotencyKey, payload]) => ({
              idempotencyKey,
              payload
            })),
            updatedState: { target, through }
          };
        }
        token = result.next;
      }
      throw createApiServiceError(
        'Sendbird channel polling exceeded ten pages; the checkpoint was not advanced.'
      );
    }
  })
  .routingMatchers(async ctx => [{ applicationId: ctx.config.applicationId }])
  .build();

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Sendbird Message Events',
  description: 'New messages retained in the history of one selected Chat channel.',
  eventSchema: messageEvent,
  selectionSchema: messageSelection
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { applicationId } = ctx.config;
      const { channelType, channelUrl } = parse(
        messageSelection,
        ctx.input.selection,
        'message channel selection'
      );
      const client = new SendbirdChatClient({ ...ctx.auth, applicationId });
      const target = JSON.stringify([applicationId, channelType, channelUrl]);
      const now = Date.now();
      const through = now - 30_000;
      const saved = checkpointFor(ctx.input.state, target, now);
      if (through <= saved.through) return { events: [], updatedState: saved };
      const events = new Map<string, z.output<typeof messageEvent>>();
      const seen = new Set<number>();
      let messageId: number | undefined;
      let previousTime = saved.through;
      for (let page = 0; page < 10; page++) {
        const result = parse(
          messagePage,
          await client.listMessages(channelType, channelUrl, {
            ...(messageId === undefined ? { messageTs: saved.through } : { messageId }),
            prevLimit: 0,
            nextLimit: 200,
            include: false,
            reverse: false,
            includeReplyType: 'ALL'
          }),
          'message page'
        );
        for (const message of result.messages) {
          if (
            message.channel_url !== channelUrl ||
            message.created_at < previousTime ||
            message.created_at <= saved.through ||
            seen.has(message.message_id)
          ) {
            throw createApiServiceError(
              'Sendbird returned an inconsistent message history page.'
            );
          }
          previousTime = message.created_at;
          seen.add(message.message_id);
          if (message.created_at > through) continue;
          const event = { applicationId, channelType, message };
          events.set(messageKey(event), event);
        }
        const last = result.messages.at(-1);
        if (!last || result.messages.length < 200 || last.created_at > through) {
          return {
            events: [...events].map(([idempotencyKey, payload]) => ({
              idempotencyKey,
              payload
            })),
            updatedState: { target, through }
          };
        }
        messageId = last.message_id;
      }
      throw createApiServiceError(
        'Sendbird message polling exceeded ten pages; the checkpoint was not advanced.'
      );
    }
  })
  .routingMatchers(async ctx => [{ applicationId: ctx.config.applicationId }])
  .build();

export const channelCreated = SlateTrigger.create(spec, {
  key: 'channel_created',
  name: 'Channel Created'
})
  .triggerGroup(channelEvents)
  .input(channelEvent)
  .output(
    z.object({
      applicationId: z.string(),
      channelType,
      channelUrl: z.string(),
      name: z.string(),
      createdAt: z.number(),
      channel: channelSchema
    })
  )
  .eventAttributes(['applicationId', 'channelType', 'channelUrl'])
  .matches(value => channelEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'channel.created',
    id: channelKey(input),
    output: {
      ...input,
      channelUrl: input.channel.channel_url,
      name: input.channel.name,
      createdAt: input.channel.created_at * 1000
    }
  }))
  .build();

export const messageSent = SlateTrigger.create(spec, {
  key: 'message_sent',
  name: 'Message Sent'
})
  .triggerGroup(messageEvents)
  .input(messageEvent)
  .output(
    z.object({
      applicationId: z.string(),
      channelType,
      channelUrl: z.string(),
      messageId: z.number(),
      sentAt: z.number(),
      senderId: z.string().optional(),
      message: messageSchema
    })
  )
  .eventAttributes(['applicationId', 'channelType', 'channelUrl', 'messageId', 'senderId'])
  .matches(value => messageEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'message.sent',
    id: messageKey(input),
    output: {
      ...input,
      channelUrl: input.message.channel_url,
      messageId: input.message.message_id,
      sentAt: input.message.created_at,
      senderId: input.message.user?.user_id
    }
  }))
  .build();
