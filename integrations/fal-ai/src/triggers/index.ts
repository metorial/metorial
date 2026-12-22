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
import { FalClient } from '../lib/client';
import { spec } from '../spec';

const endpointId = z
  .string()
  .max(512)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/);
const source = z.enum(['model', 'serverless']);
const selection = z.object({
  endpointId: endpointId.describe(
    'Model endpoint ID, or the ID of an app or route your account owns. Use search_models to discover public model IDs.'
  ),
  source: source
    .default('model')
    .describe('Use model for hosted Model APIs or serverless for an app your account owns.')
});
const instant = z.string().datetime({ offset: true });
const status = z.number().int().min(100).max(599);
const row = z.object({
  request_id: z.string().min(1),
  endpoint_id: endpointId,
  ended_at: instant.nullish(),
  status_code: status.nullish(),
  duration: z.number().nonnegative().nullish()
});
const page = z.object({
  items: z.array(row).max(100),
  next_cursor: z.string().min(1).nullable(),
  has_more: z.boolean()
});
const output = z.object({
  requestId: z.string().min(1),
  endpointId,
  source,
  endedAt: instant,
  statusCode: status,
  durationSeconds: z.number().nonnegative().nullable()
});
const ms = z.number().int();
const seenLimit = 3000;
const checkpoint = selection.extend({
  activatedAt: ms,
  through: ms,
  recheckFrom: ms.optional(),
  active: z.object({ from: ms, to: ms, cursor: z.string().min(1) }).nullish(),
  seen: z.array(seenEntrySchema).max(seenLimit)
});
const minute = 60_000;
const overlap = 30 * minute;
// This API does not expose a self-account endpoint to an API-preset key.
const credentialId = (token: string) =>
  createHash('sha256').update('fal-request-history:').update(token).digest('hex');
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'fal_request_polling' });
const requestId = (event: z.infer<typeof output>) => `${event.source}:${event.requestId}`;
const isSuccessful = (code: number) => code >= 200 && code < 300;

export const requestHistory = triggerGroup(spec, {
  key: 'request_history',
  name: 'Request History',
  description: 'Watch completed requests for a fal.ai model or owned Serverless endpoint.',
  selectionSchema: selection,
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Choose a fal.ai endpoint to watch.'
      );
      if (ctx.input.state === null) {
        const now = Date.now();
        return {
          events: [],
          updatedState: { ...selected, activatedAt: now, through: now, seen: [] }
        };
      }
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid fal.ai polling checkpoint.'
      );
      if (
        state.source !== selected.source ||
        state.endpointId !== selected.endpointId ||
        state.through < state.activatedAt
      ) {
        throw pollError('The fal.ai polling checkpoint does not match the selected endpoint.');
      }
      const from = state.recheckFrom ?? Math.max(state.activatedAt, state.through - overlap);
      const maxTo = state.through + 60 * minute;
      const to = state.active?.to ?? Math.min(Date.now() - 5 * minute, maxTo);
      if (
        from < state.activatedAt ||
        from > state.through ||
        (state.active && (state.active.from !== from || to <= state.through || to > maxTo))
      ) {
        throw pollError('Invalid fal.ai request history scan bounds.');
      }
      if (to <= state.through) return { events: [] };
      const client = new FalClient(ctx.auth.token);
      const remembered = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      const start = new Date(from).toISOString();
      const end = new Date(to).toISOString();
      let cursor = state.active?.cursor ?? null;
      const cursors = new Set(cursor === null ? [] : [cursor]);
      for (let i = 0; i < 10; i++) {
        const result = parseWithServiceError(
          page,
          await client.listRequestHistory(selected.source, {
            endpointId: selected.endpointId,
            start,
            end,
            cursor: cursor ?? undefined
          }),
          'fal.ai returned an invalid request history page.'
        );
        if (result.has_more !== (result.next_cursor !== null))
          throw pollError('fal.ai returned inconsistent request history pagination.');
        for (const item of result.items) {
          if (
            item.endpoint_id !== selected.endpointId &&
            !(
              selected.source === 'serverless' &&
              selected.endpointId.split('/').length === 2 &&
              item.endpoint_id.startsWith(`${selected.endpointId}/`)
            )
          ) {
            throw pollError('fal.ai returned request history for an unexpected endpoint.');
          }
          if (!item.ended_at || item.status_code == null) continue;
          const at = Date.parse(item.ended_at);
          if (at < from || at >= to) continue;
          const payload = {
            requestId: item.request_id,
            endpointId: item.endpoint_id,
            source: selected.source,
            endedAt: item.ended_at,
            statusCode: item.status_code,
            durationSeconds: item.duration ?? null
          };
          const idempotencyKey = requestId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (remembered.has(key)) continue;
          remembered.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }
        cursor = result.next_cursor;
        if (cursor === null) break;
        assertNewPageToken(cursors, cursor, () =>
          pollError('fal.ai repeated a request history cursor.')
        );
      }
      // Page-number cursors aren't snapshots; recheck the new portion after a multi-poll scan.
      const cutoff = Math.max(state.activatedAt, to - overlap);
      const recheckFrom =
        cursor === null ? Math.min(cutoff, state.active ? state.through : to) : from;
      return {
        events,
        updatedState: {
          ...state,
          through: cursor === null ? to : state.through,
          recheckFrom,
          active: cursor === null ? null : { from, to, cursor },
          seen: pruneSeenEntries(remembered.values(), {
            cutoff: recheckFrom,
            maxEntries: seenLimit,
            onOverflow: () => ctx.warn('fal_request_history_dedup_limit')
          })
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ keyId: credentialId(auth.token) }])
  .build();

export const requestTriggers = (
  [
    ['request_succeeded', 'Request Succeeded', 'request.succeeded', true],
    ['request_failed', 'Request Failed', 'request.failed', false]
  ] as const
).map(([key, name, type, success]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(requestHistory)
    .input(output)
    .output(output)
    .eventAttributes(['requestId', 'endpointId', 'source', 'statusCode'])
    .matches(payload => {
      const result = output.safeParse(payload);
      return result.success && isSuccessful(result.data.statusCode) === success;
    })
    .map(async ({ input }) => ({ type, id: requestId(input), output: input }))
    .build()
);
