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
import { RetellClient } from '../lib/client';
import { spec } from '../spec';

const HOUR = 3_600_000;
const PAGE_SIZE = 200;
const MAX_PAGES = 10;
const MAX_SEEN = 8_000;
const ms = z.number().int().nonnegative();
const id = z.string().min(1).max(256);
const analysis = z.record(z.string(), z.unknown());
const commonRow = z.object({
  agent_id: id,
  start_timestamp: ms.nullish(),
  end_timestamp: ms.nullish()
});
const callRow = commonRow.extend({
  call_id: id,
  call_status: z.string(),
  call_analysis: analysis.nullish(),
  disconnection_reason: z.string().nullish()
});
const chatRow = commonRow.extend({
  chat_id: id,
  chat_status: z.string(),
  chat_analysis: analysis.nullish()
});
const axisSchema = z.enum(['start_timestamp', 'end_timestamp']);
const cursorSchema = z.string().min(1).max(2048);
const page = z.object({
  items: z.array(z.unknown()).max(PAGE_SIZE),
  has_more: z.boolean(),
  pagination_key: cursorSchema.nullish()
});
const scope = (token: string) => ({
  credentialScope: createHash('sha256').update(token).digest('base64url')
});
const activeScan = z.object({ start: ms, end: ms, axis: axisSchema, cursor: cursorSchema });
const stateSchema = z
  .object({
    credentialScope: z.string(),
    startedAt: ms,
    through: ms,
    active: activeScan.nullish(),
    seen: z.array(seenEntrySchema).max(MAX_SEEN)
  })
  .refine(state => state.through >= state.startedAt);
const output = z.object({
  sessionId: id,
  agentId: id,
  status: z.enum(['ongoing', 'ended', 'error', 'not_connected']),
  startedAt: ms.optional(),
  endedAt: ms.optional(),
  disconnectionReason: z.string().optional(),
  analysis: analysis.optional()
});
const eventSchema = output.extend({
  type: z.enum([
    'call.started',
    'call.ended',
    'call.analyzed',
    'chat.started',
    'chat.ended',
    'chat.analyzed'
  ])
});
type Event = z.infer<typeof eventSchema>;
type Channel = 'call' | 'chat';
const eventId = (event: Event) => `${event.type}:${event.sessionId}`;
const historyError = (message: string) =>
  createApiServiceError(message, { reason: 'retellai_trigger_history_invalid' });

const normalize = (channel: Channel, item: unknown) => {
  if (channel === 'call') {
    const row = parseWithServiceError(
      callRow,
      item,
      'Retell returned an invalid call record.'
    );
    return {
      sessionId: row.call_id,
      agentId: row.agent_id,
      status: row.call_status,
      startedAt: row.start_timestamp,
      endedAt: row.end_timestamp,
      disconnectionReason: row.disconnection_reason,
      analysis: row.call_analysis
    };
  }
  const row = parseWithServiceError(chatRow, item, 'Retell returned an invalid chat record.');
  return {
    sessionId: row.chat_id,
    agentId: row.agent_id,
    status: row.chat_status,
    startedAt: row.start_timestamp,
    endedAt: row.end_timestamp,
    disconnectionReason: undefined,
    analysis: row.chat_analysis
  };
};

function history(channel: Channel, key: string, name: string) {
  return triggerGroup(spec, { key, name, eventSchema })
    .routingMatchers(async ctx => [scope(ctx.auth.token)])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const identity = scope(ctx.auth.token);
        const now = Date.now();
        const state =
          ctx.input.state == null
            ? null
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'Invalid Retell history checkpoint.'
              );
        if (!state || state.credentialScope !== identity.credentialScope) {
          return {
            events: [],
            updatedState: { ...identity, startedAt: now, through: now, seen: [] }
          };
        }
        const start = Math.max(state.startedAt, state.through - HOUR);
        const end = state.active?.end ?? Math.min(now, state.through + HOUR);
        if (
          state.active &&
          (state.active.start !== start || end <= state.through || end > state.through + HOUR)
        ) {
          throw historyError('Invalid Retell history scan bounds.');
        }
        if (end <= state.through) return { events: [] };
        const client = new RetellClient(ctx.auth.token);
        const events: { payload: Event; idempotencyKey: string }[] = [];
        const seen = new Map(state.seen.map(entry => [entry.key, entry]));
        const emit = (payload: Event, at: number) => {
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) return;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        };
        const finish = (active: z.infer<typeof activeScan> | null) => ({
          events,
          updatedState: {
            ...state,
            through: active ? state.through : end,
            active,
            seen: pruneSeenEntries(seen.values(), {
              cutoff: active ? start : Math.max(state.startedAt, end - HOUR),
              maxEntries: MAX_SEEN,
              onOverflow: () => ctx.warn('retell_history_dedup_limit')
            })
          }
        });
        for (const axis of axisSchema.options) {
          // A cursor belongs to one timestamp filter; don't reread a completed axis.
          if (state.active?.axis === 'end_timestamp' && axis === 'start_timestamp') continue;
          let cursor = state.active?.axis === axis ? state.active.cursor : undefined;
          const cursors = new Set(cursor === undefined ? [] : [cursor]);
          for (let i = 0; i < MAX_PAGES; i++) {
            const request = {
              limit: PAGE_SIZE,
              sort_order: 'ascending',
              ...(cursor ? { pagination_key: cursor } : {}),
              filter_criteria: { [axis]: { type: 'range', op: 'bt', value: [start, end] } }
            };
            const response = parseWithServiceError(
              page,
              await (channel === 'call'
                ? client.listCalls(request)
                : client.listChats(request)),
              'Retell returned an invalid history page.'
            );
            for (const raw of response.items) {
              const row = normalize(channel, raw);
              const occurredAt = axis === 'start_timestamp' ? row.startedAt : row.endedAt;
              if (occurredAt == null || occurredAt < start || occurredAt >= end) continue;
              const status = output.shape.status.safeParse(row.status);
              if (!status.success || (channel === 'chat' && status.data === 'not_connected'))
                continue;
              const base = {
                sessionId: row.sessionId,
                agentId: row.agentId,
                status: status.data,
                startedAt: row.startedAt ?? undefined,
                endedAt: row.endedAt ?? undefined,
                disconnectionReason: row.disconnectionReason ?? undefined
              } satisfies z.infer<typeof output>;
              if (axis === 'start_timestamp') {
                if (status.data !== 'not_connected')
                  emit({ ...base, type: `${channel}.started` }, occurredAt);
              } else if (status.data !== 'ongoing') {
                emit({ ...base, type: `${channel}.ended` }, occurredAt);
                if (row.analysis) {
                  emit(
                    { ...base, type: `${channel}.analyzed`, analysis: row.analysis },
                    occurredAt
                  );
                }
              }
            }
            if (!response.has_more) break;
            if (!response.pagination_key)
              throw historyError('Retell omitted the next history cursor.');
            assertNewPageToken(cursors, response.pagination_key, () =>
              historyError('Retell repeated a history cursor.')
            );
            cursor = response.pagination_key;
            if (i === MAX_PAGES - 1) return finish({ start, end, axis, cursor });
          }
        }
        return finish(null);
      }
    })
    .build();
}

export const callEvents = history('call', 'call_history', 'Call History');
export const chatEvents = history('chat', 'chat_history', 'Chat History');

function historyTrigger(
  group: typeof callEvents,
  type: Event['type'],
  key: string,
  name: string,
  description: string
) {
  const input = eventSchema.extend({ type: z.literal(type) }).refine(payload => {
    if (type.endsWith('.started'))
      return payload.startedAt !== undefined && payload.status !== 'not_connected';
    return (
      payload.endedAt !== undefined &&
      payload.status !== 'ongoing' &&
      (!type.endsWith('.analyzed') || payload.analysis !== undefined)
    );
  });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(group)
    .input(input)
    .output(output)
    .eventAttributes(['sessionId', 'agentId', 'status'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { type, ...fields } }) => ({
      type,
      id: eventId({ type, ...fields }),
      output: fields
    }))
    .build();
}

export const callEnded = historyTrigger(
  callEvents,
  'call.ended',
  'call_ended',
  'Call Ended',
  'A voice call reached a terminal status in Retell AI call history.'
);
export const callStarted = historyTrigger(
  callEvents,
  'call.started',
  'call_started',
  'Call Started',
  'A started voice call appears in Retell AI call history.'
);
export const callAnalyzed = historyTrigger(
  callEvents,
  'call.analyzed',
  'call_analyzed',
  'Call Analyzed',
  'Post-call analysis is available in Retell AI call history.'
);
export const chatEnded = historyTrigger(
  chatEvents,
  'chat.ended',
  'chat_ended',
  'Chat Ended',
  'A chat reached a terminal status in Retell AI chat history.'
);
export const chatStarted = historyTrigger(
  chatEvents,
  'chat.started',
  'chat_started',
  'Chat Started',
  'A started chat appears in Retell AI chat history.'
);
export const chatAnalyzed = historyTrigger(
  chatEvents,
  'chat.analyzed',
  'chat_analyzed',
  'Chat Analyzed',
  'Post-chat analysis is available in Retell AI chat history.'
);
