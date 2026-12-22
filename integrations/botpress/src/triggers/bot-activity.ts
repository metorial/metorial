import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { RuntimeClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1).max(256);
const botId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const selectionSchema = z.object({
  botId: botId.describe('Bot to watch. Use List Bots to find its ID.')
});
const date = z.string().datetime({ offset: true });
const cursor = z.object({ nextToken: z.string().nullish() });
const conversation = z.object({
  id,
  createdAt: date,
  channel: z.string(),
  integration: z.string()
});
const message = z.object({
  id,
  createdAt: date,
  conversationId: id,
  userId: id.nullish(),
  direction: z.enum(['incoming', 'outgoing']),
  type: z.string(),
  payload: z.record(z.string(), z.unknown())
});
const conversations = z.object({ meta: cursor, conversations: z.array(conversation) });
const messages = z.object({ meta: cursor, messages: z.array(message) });
const conversationOutput = conversation.extend({ botId });
const messageOutput = message.extend({ botId });
const conversationEvent = z.object({
  event: z.literal('conversation.created'),
  data: conversationOutput
});
const messageEvent = z.object({ event: z.literal('message.created'), data: messageOutput });
const eventSchema = z.discriminatedUnion('event', [conversationEvent, messageEvent]);
type Event = z.infer<typeof eventSchema>;
type Window = { afterDate: string; beforeDate: string; nextToken?: string };
const overlap = 120_000;
const pageLimit = 20;
const eventLimit = 2000;
const maxWindowMs = 3_600_000;
const timestampStepMs = 1;
const intervalSeconds = 900;
const cadenceMs = intervalSeconds * 1000;
const stateSchema = selectionSchema.extend({
  credential: z.string().length(64),
  startedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  overlapFrom: z.number().int().nonnegative().optional(),
  windowMs: z.number().int().min(timestampStepMs).max(maxWindowMs).optional(),
  lastCompleteSpanMs: z.number().int().min(timestampStepMs).max(maxWindowMs).optional(),
  nextCadenceProbeAt: z.number().int().nonnegative().optional(),
  seen: z.array(seenEntrySchema).max(eventLimit)
});
const credentialIdentity = (token: string) => createHash('sha256').update(token).digest('hex');
const eventId = (event: Event) => `${event.data.botId}:${event.event}:${event.data.id}`;

// https://botpress.com/docs/api-reference/runtime-api/openapi/listConversations/
// https://botpress.com/docs/api-reference/runtime-api/openapi/listMessages/
export const botActivity = triggerGroup(spec, {
  key: 'bot_activity',
  name: 'Bot Activity',
  description: 'Watch new conversations and messages across channels on a selected bot.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ctx => [{ credential: credentialIdentity(ctx.auth.token) }])
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const { botId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Botpress bot.'
      );
      const credential = credentialIdentity(ctx.auth.token);
      const client = new RuntimeClient({ token: ctx.auth.token, botId });
      const now = Date.now();
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Botpress checkpoint.'
            );
      if (!state || state.botId !== botId || state.credential !== credential) {
        const afterDate = new Date(now - 1000).toISOString();
        const beforeDate = new Date(now).toISOString();
        parseWithServiceError(
          conversations,
          await client.listConversations({ afterDate, beforeDate }),
          'Botpress returned an invalid conversation page.'
        );
        return {
          events: [],
          updatedState: { botId, credential, startedAt: now, through: now, seen: [] }
        };
      }

      const availableTo = now - 60_000;
      const fallbackTo = Math.min(
        availableTo,
        state.through + (state.windowMs ?? maxWindowMs)
      );
      if (fallbackTo <= state.through) return { events: [] };
      // Occasionally test whether we can keep pace even without the usual growth headroom.
      const cadenceTo = state.through + cadenceMs;
      const probeCadence =
        state.windowMs !== undefined &&
        state.windowMs === state.lastCompleteSpanMs &&
        fallbackTo < cadenceTo &&
        cadenceTo <= availableTo &&
        now >= (state.nextCadenceProbeAt ?? 0);
      const initialTo = probeCadence ? cadenceTo : fallbackTo;
      const nextCadenceProbeAt = probeCadence ? now + 2 * cadenceMs : state.nextCadenceProbeAt;
      const readWindow = async (from: number, to: number) => {
        const window = {
          afterDate: new Date(from).toISOString(),
          beforeDate: new Date(to).toISOString()
        };
        const seen = new Map(state.seen.map(entry => [entry.key, entry.at]));
        const events: { payload: Event; idempotencyKey: string }[] = [];
        const collect = (payload: Event) => {
          if (events.length > eventLimit) return;
          const at = Date.parse(payload.data.createdAt);
          if (at < from || at <= state.startedAt || at > to) return;
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) return;
          seen.set(key, at);
          events.push({ payload, idempotencyKey });
        };
        const readConversations = async (input: Window) => {
          const page = parseWithServiceError(
            conversations,
            await client.listConversations({
              ...input,
              sortField: 'createdAt',
              sortDirection: 'asc'
            }),
            'Botpress returned an invalid conversation page.'
          );
          for (const row of page.conversations)
            collect({ event: 'conversation.created', data: { ...row, botId } });
          return page.meta.nextToken;
        };
        const readMessages = async (input: Window) => {
          const page = parseWithServiceError(
            messages,
            await client.listMessages(input),
            'Botpress returned an invalid message page.'
          );
          for (const row of page.messages)
            collect({ event: 'message.created', data: { ...row, botId } });
          return page.meta.nextToken;
        };
        let peakPages = 0;
        for (const read of [readConversations, readMessages]) {
          const tokens = new Set<string>();
          let nextToken: string | null | undefined;
          for (let index = 0; index < pageLimit; index++) {
            nextToken = await read({ ...window, nextToken: nextToken ?? undefined });
            peakPages = Math.max(peakPages, index + 1);
            assertNewPageToken(tokens, nextToken, () =>
              createApiServiceError('Botpress repeated a polling page token.')
            );
            if (events.length > eventLimit) return null;
            if (!nextToken) break;
          }
          if (nextToken) return null;
        }
        return { seen, events, peakPages };
      };

      const firstUnread = state.through + timestampStepMs;
      let overlapFrom = state.overlapFrom;
      let from = Math.max(overlapFrom ?? state.startedAt, state.through - overlap);
      let to = initialTo;
      const halfSpan = () => Math.max(timestampStepMs, Math.floor((to - state.through) / 2));
      let batch = await readWindow(from, to);
      const recovered = batch === null;
      let recoverySpan: number | undefined;
      if (batch === null) {
        ctx.warn('botpress_activity_poll_limit');
        if (probeCadence) {
          to = fallbackTo;
          batch = await readWindow(from, to);
        }
        // A Botpress window can require up to 20 pages per resource. Try one smaller window
        // before spending more reads on the minimum probe and optional overlap-free retry.
        if (batch === null && to > firstUnread) {
          to = state.through + halfSpan();
          batch = await readWindow(from, to);
        }
        if (batch === null && from < firstUnread) {
          const probe = to === firstUnread ? null : await readWindow(from, firstUnread);
          if (probe === null) {
            // Inclusive bounds: the late rows and the first unread millisecond may fit only separately.
            const late = await readWindow(from, state.through);
            if (late?.events.length)
              return {
                events: late.events,
                updatedState: {
                  ...state,
                  overlapFrom: firstUnread,
                  nextCadenceProbeAt,
                  seen: []
                }
              };
            from = overlapFrom = firstUnread;
            batch = await readWindow(from, to);
          } else {
            recoverySpan = halfSpan();
            to = firstUnread;
            batch = probe;
          }
        }
        if (batch === null) {
          if (to === firstUnread)
            throw createApiServiceError(
              'Botpress exceeded the event or page limit in the shortest polling window.'
            );
          return {
            events: [],
            updatedState: { ...state, windowMs: halfSpan(), nextCadenceProbeAt }
          };
        }
        if (to < initialTo) recoverySpan ??= to - state.through;
      }

      const { events, peakPages, seen } = batch;
      // Keep a successful reduced size; only probe for growth after a comfortably sparse poll.
      const span = to - state.through;
      const windowMs =
        probeCadence && !recovered
          ? cadenceMs
          : !recovered &&
              span === state.windowMs &&
              peakPages <= pageLimit * 0.75 &&
              events.length <= eventLimit * 0.75
            ? Math.min(maxWindowMs, Math.ceil(span * 1.25))
            : (recoverySpan ?? state.windowMs);
      const recent = pruneSeenEntries(
        [...seen].map(([key, at]) => ({ key, at })),
        { cutoff: Math.max(from, to - overlap), maxEntries: eventLimit + 1 }
      );
      // Keep every ID at the retained timestamps, or move past that entire timestamp.
      const dropped = recent[eventLimit];
      return {
        events,
        updatedState: {
          ...state,
          through: to,
          overlapFrom: dropped ? dropped.at + timestampStepMs : overlapFrom,
          windowMs,
          lastCompleteSpanMs: span,
          nextCadenceProbeAt,
          seen: dropped ? recent.filter(entry => entry.at > dropped.at) : recent
        }
      };
    }
  })
  .build();

export const botActivityTriggers = [
  SlateTrigger.create(spec, { key: 'conversation_created', name: 'Conversation Created' })
    .triggerGroup(botActivity)
    .input(conversationEvent)
    .output(conversationOutput)
    .eventAttributes(['botId', 'channel', 'integration'])
    .matches(payload => conversationEvent.safeParse(payload).success)
    .map(async ({ input }) => ({ type: input.event, id: eventId(input), output: input.data }))
    .build(),
  SlateTrigger.create(spec, { key: 'message_created', name: 'Message Created' })
    .triggerGroup(botActivity)
    .input(messageEvent)
    .output(messageOutput)
    .eventAttributes(['botId', 'conversationId', 'direction', 'type'])
    .matches(payload => messageEvent.safeParse(payload).success)
    .map(async ({ input }) => ({ type: input.event, id: eventId(input), output: input.data }))
    .build()
];
