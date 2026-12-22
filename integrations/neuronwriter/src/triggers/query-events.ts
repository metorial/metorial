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
import { NeuronWriterClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 30 * 60_000;
const limit = 5_000;
const id = z.string().min(1).max(128);
const date = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  projectId: id.describe('The NEURONwriter project to watch.')
});
const checkpoint = z
  .object({
    projectId: id,
    startedAt: z.int().nonnegative(),
    checkedAt: z.int().nonnegative(),
    seen: z.array(seenEntrySchema).max(limit),
    readyIds: z.array(id).max(limit).optional()
  })
  .refine(state => state.startedAt <= state.checkedAt);
const eventSchema = z.object({
  type: z.enum(['query.created', 'query.ready']),
  eventId: z.string(),
  projectId: id,
  queryId: id,
  keyword: z.string().nullable(),
  source: z.string(),
  createdAt: date,
  occurredAt: date
});

export const queryEvents = triggerGroup(spec, {
  key: 'query_events',
  name: 'Query Events',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    projectId: {
      list: async ({ auth, input }) => {
        if (input.pageToken != null) {
          throw createApiServiceError('NEURONwriter does not paginate projects.');
        }
        const search = input.query?.trim().toLowerCase();
        const projects = await new NeuronWriterClient(auth.token).listProjects();
        return {
          options: projects
            .filter(
              row => !search || `${row.name} ${row.project}`.toLowerCase().includes(search)
            )
            .map(row => ({ value: row.project, label: row.name || row.project })),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ({ auth }) => [
    { credentialScope: createHash('sha256').update(auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const { projectId } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select a NEURONwriter project to watch.'
      );
      const state = parseWithServiceError(
        checkpoint.nullish(),
        input.state,
        'The saved NEURONwriter query checkpoint is invalid.'
      );
      if (state && state.projectId !== projectId) {
        throw createApiServiceError(
          'The saved query checkpoint belongs to a different project.'
        );
      }
      const now = Date.now();
      if (state && now < state.checkedAt) return { events: [] };
      const startedAt = state?.startedAt ?? now;
      const from = Math.max(startedAt, (state?.checkedAt ?? now) - overlap);
      const client = new NeuronWriterClient(auth.token);
      const seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      // `updated` also moves on later edits, so readiness is tracked by query ID.
      const knownReady = state?.readyIds && new Set(state.readyIds);
      let readyIds: string[] = [];

      // The guide describes the creation/update fields but gives no cursor or reliable range filter
      // for readiness. Read complete lists for this project and apply the window locally.
      for (const type of ['query.created', 'query.ready'] as const) {
        const rows = await client.listTriggerQueries(
          projectId,
          type === 'query.ready' ? 'ready' : undefined
        );
        if (type === 'query.ready') {
          readyIds = [...new Set([...rows.map(row => row.query), ...(state?.readyIds ?? [])])];
        }
        for (const row of rows) {
          if (type === 'query.ready' && row.status !== undefined && row.status !== 'ready') {
            throw createApiServiceError(
              'NEURONwriter returned a non-ready query for the ready filter.'
            );
          }
          const occurredAt = parseWithServiceError(
            date,
            type === 'query.ready' ? row.updated : row.created,
            'NEURONwriter returned a query without its event timestamp.'
          );
          const at = Date.parse(occurredAt);
          if (type === 'query.ready') {
            if (!knownReady || knownReady.has(row.query)) continue;
          } else if (at <= startedAt || at < from || at > now) continue;
          const eventId = JSON.stringify(
            type === 'query.ready'
              ? [type, projectId, row.query]
              : [type, projectId, row.query, at]
          );
          const key = seenEntryKey(eventId);
          if (seen.has(key)) continue;
          const payload = parseWithServiceError(
            eventSchema,
            {
              type,
              eventId,
              projectId,
              queryId: row.query,
              keyword: row.keyword ?? null,
              source: row.source,
              createdAt: row.created,
              occurredAt
            },
            'NEURONwriter returned invalid query event data.'
          );
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey: eventId });
        }
      }

      events.sort(
        (a, b) => Date.parse(a.payload.occurredAt) - Date.parse(b.payload.occurredAt)
      );
      return {
        events,
        updatedState: {
          projectId,
          startedAt,
          checkedAt: now,
          readyIds: readyIds.slice(0, limit),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: now - overlap,
            maxEntries: limit,
            onOverflow: () => {
              throw createApiServiceError(
                'The NEURONwriter query deduplication limit was reached.'
              );
            }
          })
        }
      };
    }
  })
  .build();

const trigger = (key: string, name: string, type: z.infer<typeof eventSchema>['type']) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(queryEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['projectId', 'queryId', 'source'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input }) => ({ type: input.type, id: input.eventId, output: input }))
    .build();

export const queryCreated = trigger('query_created', 'Query Created', 'query.created');
export const queryReady = trigger('query_ready', 'Query Analysis Ready', 'query.ready');
