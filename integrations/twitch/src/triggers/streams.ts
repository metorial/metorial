import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { TwitchClient } from '../lib/client';
import { spec } from '../spec';

const online = 'stream.online';
const offline = 'stream.offline';
const types = [online, offline] as const;
const typeSchema = z.enum(types);
const twitchId = z.string().regex(/^\d{1,32}$/);
const opaqueId = z.string().min(1).max(256);
const eventTime = z.iso.datetime({ offset: true });
const sessionSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
  subscriptions: z.object({ [online]: opaqueId, [offline]: opaqueId })
});
const stateSchema = z.object({
  userId: twitchId,
  session: sessionSchema.nullable()
});
const frameSchema = z.object({
  metadata: z.object({
    message_type: z.string(),
    message_id: opaqueId,
    message_timestamp: eventTime,
    subscription_type: z.string().optional(),
    subscription_version: z.string().optional()
  }),
  payload: z.unknown()
});
const welcomeSchema = z.object({
  session: z.object({ id: sessionSchema.shape.id, status: z.literal('connected') })
});
const reconnectSchema = z.object({
  session: z.object({ id: sessionSchema.shape.id, status: z.literal('reconnecting') })
});
const deliverySchema = z.object({
  subscription: z.object({
    id: opaqueId,
    status: z.string(),
    type: typeSchema,
    version: z.literal('1'),
    condition: z.object({ broadcaster_user_id: twitchId }),
    transport: z.object({ method: z.literal('websocket'), session_id: sessionSchema.shape.id })
  }),
  event: z.unknown().optional()
});
const broadcasterSchema = z.object({
  broadcaster_user_id: twitchId,
  broadcaster_user_login: z.string().min(1),
  broadcaster_user_name: z.string().min(1)
});
const onlineSchema = broadcasterSchema.extend({
  id: twitchId,
  started_at: eventTime,
  type: z.string().min(1)
});
const offlineSchema = broadcasterSchema.extend({ id: twitchId.optional() });
const outputSchema = z.object({
  broadcasterId: twitchId,
  broadcasterLogin: z.string(),
  broadcasterName: z.string(),
  occurredAt: eventTime,
  streamId: twitchId.optional(),
  startedAt: eventTime.optional(),
  streamType: z.string().optional()
});
const eventSchema = outputSchema.extend({ type: typeSchema, messageId: opaqueId });
const onlineEventSchema = eventSchema.extend({
  type: z.literal(online),
  streamId: twitchId,
  startedAt: eventTime,
  streamType: z.string().min(1)
});
const offlineEventSchema = eventSchema.extend({ type: z.literal(offline) });

export const streamEvents = triggerGroup(spec, {
  key: 'stream_events',
  name: 'Stream Events',
  description: 'Watch the connected Twitch channel go live or offline.',
  eventSchema
})
  // The gateway routes only to its own connection.
  .routingMatchers(async () => [])
  .gateway({
    connect: async ({ auth }) => {
      const twitch = new TwitchClient(auth.token, auth.clientId, auth.userId);
      const userId = await twitch.requireUser();
      return {
        url: 'wss://eventsub.wss.twitch.tv/ws',
        state: { userId, session: null }
      };
    },
    receive: async ctx => {
      const { auth, input } = ctx;
      const state = parseWithServiceError(
        stateSchema,
        input.state,
        'Twitch EventSub session state is invalid.'
      );
      if (auth.userId && state.userId !== auth.userId)
        throw createApiServiceError(
          'The Twitch EventSub session belongs to a different connection.'
        );
      if (input.closed) return { close: { reconnect: true } };

      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let session = state.session;
      let close: { reconnect: boolean; reason: string } | undefined;
      for (const raw of input.frames) {
        let value: unknown;
        try {
          value = JSON.parse(raw);
        } catch {
          ctx.warn('twitch_eventsub_invalid_frame');
          continue;
        }
        const result = frameSchema.safeParse(value);
        if (!result.success) {
          ctx.warn('twitch_eventsub_invalid_frame');
          continue;
        }
        const { metadata, payload } = result.data;
        if (metadata.message_type === 'session_welcome' && !session) {
          const { session: welcomed } = parseWithServiceError(
            welcomeSchema,
            payload,
            'Twitch sent an invalid EventSub welcome message.'
          );
          const twitch = new TwitchClient(auth.token, auth.clientId, state.userId);
          const [started, stopped] = await Promise.allSettled([
            twitch.subscribeToStreamEvent(online, state.userId, welcomed.id),
            twitch.subscribeToStreamEvent(offline, state.userId, welcomed.id)
          ]);
          // Both attempts settle before a failed receive closes the socket and its subscriptions.
          if (started.status === 'rejected') throw started.reason;
          if (stopped.status === 'rejected') throw stopped.reason;
          session = {
            id: welcomed.id,
            subscriptions: { [online]: started.value, [offline]: stopped.value }
          };
          continue;
        }
        if (metadata.message_type === 'session_reconnect') {
          const moved = reconnectSchema.safeParse(payload);
          if (!session || !moved.success || moved.data.session.id !== session.id) {
            ctx.warn('twitch_eventsub_reconnect_session_mismatch');
            continue;
          }
          // The hub supports only one socket at a time; Twitch's seamless transfer requires
          // keeping the old socket open until the replacement receives its welcome.
          close ??= { reconnect: true, reason: 'Twitch moved the EventSub connection.' };
          continue;
        }
        if (
          !session ||
          (metadata.message_type !== 'notification' && metadata.message_type !== 'revocation')
        )
          continue;
        const delivery = deliverySchema.safeParse(payload);
        if (!delivery.success) {
          ctx.warn('twitch_eventsub_invalid_delivery');
          continue;
        }
        const { subscription, event } = delivery.data;
        const type = subscription.type;
        if (
          metadata.subscription_type !== type ||
          metadata.subscription_version !== subscription.version ||
          subscription.id !== session.subscriptions[type] ||
          subscription.condition.broadcaster_user_id !== state.userId ||
          subscription.transport.session_id !== session.id
        ) {
          ctx.warn('twitch_eventsub_subscription_mismatch');
          continue;
        }
        if (metadata.message_type === 'revocation') {
          if (
            ['authorization_revoked', 'user_removed', 'version_removed'].includes(
              subscription.status
            )
          )
            close = {
              reconnect: false,
              reason: 'Twitch revoked a stream event subscription.'
            };
          continue;
        }
        const broadcaster = offlineSchema.safeParse(event);
        if (
          subscription.status !== 'enabled' ||
          !broadcaster.success ||
          broadcaster.data.broadcaster_user_id !== state.userId
        ) {
          ctx.warn('twitch_eventsub_invalid_broadcaster');
          continue;
        }
        const started = type === online ? onlineSchema.safeParse(event) : undefined;
        if (started && !started.success) {
          ctx.warn('twitch_eventsub_invalid_online_event');
          continue;
        }
        const { broadcaster_user_login, broadcaster_user_name, id } = broadcaster.data;
        events.push({
          idempotencyKey: metadata.message_id,
          payload: {
            type,
            messageId: metadata.message_id,
            broadcasterId: state.userId,
            broadcasterLogin: broadcaster_user_login,
            broadcasterName: broadcaster_user_name,
            occurredAt: metadata.message_timestamp,
            ...(id ? { streamId: id } : {}),
            ...(started?.success
              ? { startedAt: started.data.started_at, streamType: started.data.type }
              : {})
          }
        });
      }
      return { state: { ...state, session }, events, close };
    }
  })
  .build();

export const streamOnline = SlateTrigger.create(spec, {
  key: 'stream_online',
  name: 'Stream Online'
})
  .triggerGroup(streamEvents)
  .input(onlineEventSchema)
  .output(outputSchema)
  .eventAttributes(['broadcasterId', 'streamId'])
  .matches(payload => onlineEventSchema.safeParse(payload).success)
  .map(async ({ input: { type, messageId, ...output } }) => ({ type, id: messageId, output }))
  .build();

export const streamOffline = SlateTrigger.create(spec, {
  key: 'stream_offline',
  name: 'Stream Offline'
})
  .triggerGroup(streamEvents)
  .input(offlineEventSchema)
  .output(outputSchema)
  .eventAttributes(['broadcasterId', 'streamId'])
  .matches(payload => offlineEventSchema.safeParse(payload).success)
  .map(async ({ input: { type, messageId, ...output } }) => ({ type, id: messageId, output }))
  .build();
