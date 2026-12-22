import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { FlowiseClient, parseFlowiseList } from '../lib/client';
import { spec } from '../spec';

const flowId = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const selectionSchema = z.object({
  chatflowId: flowId.describe('Flow to watch. Use List Chatflows to find its ID.')
});
const rowSchema = z.object({
  id: z.string().uuid(),
  chatflowid: flowId,
  createdDate: timestamp,
  role: z.string(),
  chatId: z.string().optional(),
  sessionId: z.string().nullish(),
  content: z.string().optional(),
  chatType: z.string().optional()
});
const outputSchema = z.object({
  messageId: rowSchema.shape.id,
  chatflowId: flowId,
  createdAt: timestamp,
  chatId: rowSchema.shape.chatId,
  sessionId: rowSchema.shape.sessionId,
  content: rowSchema.shape.content,
  chatType: rowSchema.shape.chatType
});
const role = z.enum(['userMessage', 'apiMessage']);
const eventSchema = outputSchema.extend({ role });
const maxMessages = 1000;
const overlap = 120_000;
const maxWindowMs = 3_600_000;
const timestampStepMs = 1;
const forwardRetries = 2;
const intervalSeconds = 900;
const cadenceMs = intervalSeconds * 1000;
const stateSchema = selectionSchema.extend({
  connection: z.string().length(64),
  startedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  overlapFrom: z.number().int().nonnegative().optional(),
  windowMs: z.number().int().min(timestampStepMs).max(maxWindowMs).optional(),
  lastCompleteSpanMs: z.number().int().min(timestampStepMs).max(maxWindowMs).optional(),
  nextCadenceProbeAt: z.number().int().nonnegative().optional(),
  seen: z.array(seenEntrySchema).max(maxMessages)
});
const connectionIdentity = (baseUrl: string, token: string) =>
  createHash('sha256')
    .update(JSON.stringify([baseUrl, token]))
    .digest('hex');

// https://docs.flowiseai.com/api-reference/chat-message
export const chatMessages = triggerGroup(spec, {
  key: 'chat_messages',
  name: 'Chat Messages',
  description: 'Watch new user messages and flow replies in a Flowise chatflow.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ctx => [
    { connection: connectionIdentity(ctx.config.baseUrl, ctx.auth.token) }
  ])
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const { chatflowId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Flowise chatflow.'
      );
      const connection = connectionIdentity(ctx.config.baseUrl, ctx.auth.token);
      const client = new FlowiseClient({ baseUrl: ctx.config.baseUrl, token: ctx.auth.token });
      const now = Date.now();
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(stateSchema, ctx.input.state, 'Invalid Flowise checkpoint.');
      if (!state || state.chatflowId !== chatflowId || state.connection !== connection) {
        const selected = z
          .object({ id: flowId })
          .safeParse(await client.getChatflow(chatflowId));
        if (!selected.success || selected.data.id !== chatflowId)
          throw createApiServiceError('Flowise did not return the selected chatflow.');
        return {
          events: [],
          updatedState: { chatflowId, connection, startedAt: now, through: now, seen: [] }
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
        const result = await client.getChatMessages(chatflowId, {
          order: 'ASC',
          startDate: new Date(from).toISOString(),
          endDate: new Date(to).toISOString()
        });
        const { items, total } = parseFlowiseList(result);
        // The public route returns an array; a wrapped response must account for its rows.
        if (
          !Array.isArray(result) &&
          (total === undefined || !Number.isSafeInteger(total) || total < items.length)
        )
          throw createApiServiceError('Flowise returned an invalid message count.');
        if (items.length > maxMessages || (total ?? 0) > maxMessages) return null;
        if (total !== undefined && total !== items.length) {
          ctx.warn('flowise_chat_messages_poll_incomplete');
          throw createApiServiceError('Flowise returned an incomplete message window.');
        }
        const seen = new Map(state.seen.map(entry => [entry.key, entry.at]));
        const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
        for (const raw of items) {
          const row = parseWithServiceError(
            rowSchema,
            raw,
            'Flowise returned an invalid message.'
          );
          if (row.chatflowid !== chatflowId)
            throw createApiServiceError(
              'Flowise returned a message from a different chatflow.'
            );
          const at = Date.parse(row.createdDate);
          const kind = role.safeParse(row.role);
          if (!kind.success || at < from || at <= state.startedAt || at > to) continue;
          const idempotencyKey = `${chatflowId}:${row.id}`;
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, at);
          events.push({
            idempotencyKey,
            payload: {
              role: kind.data,
              messageId: row.id,
              chatflowId,
              createdAt: row.createdDate,
              chatId: row.chatId,
              sessionId: row.sessionId,
              content: row.content,
              chatType: row.chatType
            }
          });
        }
        return { count: items.length, events, seen };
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
        ctx.warn('flowise_chat_messages_poll_limit');
        if (probeCadence) {
          to = fallbackTo;
          batch = await readWindow(from, to);
        }
        for (
          let attempt = 0;
          batch === null && to > firstUnread && attempt < forwardRetries;
          attempt++
        ) {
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
              'Flowise exceeded the message limit in the shortest polling window.'
            );
          return {
            events: [],
            updatedState: { ...state, windowMs: halfSpan(), nextCadenceProbeAt }
          };
        }
        if (to < initialTo) recoverySpan ??= to - state.through;
      }

      // Keep a successful reduced size; only probe for growth after a comfortably sparse poll.
      const { count, events, seen } = batch;
      const span = to - state.through;
      const windowMs =
        probeCadence && !recovered
          ? cadenceMs
          : !recovered && span === state.windowMs && count <= maxMessages * 0.75
            ? Math.min(maxWindowMs, Math.ceil(span * 1.25))
            : (recoverySpan ?? state.windowMs);
      const recent = pruneSeenEntries(
        [...seen].map(([key, at]) => ({ key, at })),
        { cutoff: Math.max(from, to - overlap), maxEntries: maxMessages + 1 }
      );
      // Keep every ID at the retained timestamps, or move past that entire timestamp.
      const dropped = recent[maxMessages];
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

export const chatMessageTriggers = (
  [
    [
      'user_message_created',
      'User Message Created',
      'chat.user_message_created',
      'userMessage'
    ],
    ['flow_reply_created', 'Flow Reply Created', 'chat.flow_reply_created', 'apiMessage']
  ] as const
).map(([key, name, type, messageRole]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(chatMessages)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['chatflowId', 'chatId', 'sessionId', 'chatType'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.role === messageRole;
    })
    .map(async ({ input: { role: _role, ...output } }) => ({
      type,
      id: `${output.chatflowId}:${output.messageId}`,
      output
    }))
    .build()
);
