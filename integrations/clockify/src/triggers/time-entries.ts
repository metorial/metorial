import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createApiClient } from '../lib/client';
import { dataRegionSchema } from '../lib/schemas';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 5;
const pageHistoryLimit = pageLimit * 2;
const overlap = 120_000;
const hour = 3_600_000;
const clockifyId = z.string().regex(/^[a-f0-9]{24}$/i);
const instant = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  workspaceId: clockifyId.describe('The Clockify workspace to watch.')
});
const workspaces = z.array(z.object({ id: clockifyId, name: z.string() }));
const entity = z.object({
  id: clockifyId,
  documentType: z.literal('TIME_ENTRY'),
  auditMetadata: z.object({ createdAt: instant, updatedAt: instant.nullish() }),
  workspaceId: clockifyId.optional(),
  userId: clockifyId.nullish(),
  projectId: clockifyId.nullish(),
  description: z.string().nullish()
});
const eventSchema = z.object({
  workspaceId: clockifyId,
  entryId: clockifyId,
  userId: clockifyId.nullable(),
  projectId: clockifyId.nullable(),
  description: z.string().nullable(),
  createdAt: instant,
  updatedAt: instant
});
const feedSchema = z.enum(['created', 'updated']);
const pendingSchema = z.object({
  until: z.int().nonnegative(),
  feed: feedSchema,
  page: z.int().positive(),
  lastPageIds: z.array(clockifyId).max(pageSize),
  recentPages: z.array(z.string().regex(/^[A-Za-z0-9_-]{16}$/)).max(pageHistoryLimit)
});
const stateSchema = selectionSchema.extend({
  dataRegion: dataRegionSchema,
  startedAt: z.int().nonnegative(),
  through: z.int().nonnegative(),
  seen: z.record(z.string().max(100), z.int().nonnegative()),
  pending: pendingSchema.optional()
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.workspaceId}:${event.entryId}:${event.updatedAt}`;
type Connection = Pick<Parameters<typeof createApiClient>[0], 'auth' | 'config'>;
const listWorkspaces = async ({ auth, config }: Connection) =>
  parseWithServiceError(
    workspaces,
    await createApiClient({ auth, config, input: {} }).getWorkspaces(),
    'Clockify returned invalid workspaces.'
  );
const timeParam = (time: number) => new Date(time).toISOString().replace('.000Z', 'Z');
const pageKey = (ids: Iterable<string>) => seenEntryKey([...ids].sort().join(':'));

export const timeEntryChanges = triggerGroup(spec, {
  key: 'time_entry_changes',
  name: 'Time Entry Changes',
  description: 'Watch time entry revisions in a Clockify workspace.',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    workspaceId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError(
            'Clockify workspace discovery does not use a page token.'
          );
        const query = ctx.input.query?.toLowerCase();
        return {
          options: (await listWorkspaces(ctx))
            .filter(
              workspace =>
                !query || `${workspace.name} ${workspace.id}`.toLowerCase().includes(query)
            )
            .map(workspace => ({ value: workspace.id, label: workspace.name })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { workspaceId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Clockify workspace.'
      );
      const client = createApiClient({
        auth: ctx.auth,
        config: ctx.config,
        input: { workspaceId }
      });
      const { dataRegion } = client;
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state == null) {
        parseWithServiceError(
          z.array(entity).max(1),
          await client.getTimeEntryChanges('created', {
            start: timeParam(now - 1000),
            end: timeParam(now),
            page: 1,
            limit: 1
          }),
          'Clockify returned invalid time entry revisions.'
        );
        return {
          events: [],
          updatedState: { workspaceId, dataRegion, startedAt: now, through: now, seen: {} }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Clockify change polling state.'
      );
      if (
        state.workspaceId !== workspaceId ||
        state.dataRegion !== dataRegion ||
        state.startedAt > state.through ||
        state.through > now
      )
        throw createApiServiceError(
          'The Clockify checkpoint does not match this workspace, region or time.'
        );

      const lower = Math.max(state.startedAt, state.through - overlap);
      const upperLimit = Math.min(now, state.through + hour);
      const until = state.pending?.until ?? upperLimit;
      let feed: z.infer<typeof feedSchema> | null = state.pending?.feed ?? 'created';
      let page = state.pending?.page ?? 1;
      let lastPageIds = state.pending?.lastPageIds ?? [];
      let recentPages = new Set(state.pending?.recentPages);
      if (
        state.pending &&
        (until <= state.through ||
          until > upperLimit ||
          until % 1000 !== 0 ||
          page > Number.MAX_SAFE_INTEGER - pageLimit ||
          recentPages.size !== Math.min(page - 1, pageHistoryLimit) ||
          recentPages.size !== state.pending.recentPages.length ||
          (page === 1
            ? lastPageIds.length !== 0
            : new Set(lastPageIds).size !== pageSize ||
              state.pending.recentPages.at(-1) !== pageKey(lastPageIds)))
      )
        throw createApiServiceError('Invalid Clockify change feed paging checkpoint.');
      if (until === state.through) return { events: [] };

      const keepFrom = Math.max(state.startedAt, until - overlap);
      const seen = new Map(Object.entries(state.seen).filter(([, time]) => time >= lower));
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      let feedIds = new Set(lastPageIds);
      for (let request = 0; request < pageLimit && feed !== null; request++) {
        const records: z.infer<typeof entity>[] = parseWithServiceError(
          z.array(entity).max(pageSize),
          await client.getTimeEntryChanges(feed, {
            start: timeParam(lower - 1000),
            end: timeParam(until),
            page,
            limit: pageSize
          }),
          'Clockify returned invalid time entry revisions.'
        );
        for (const row of records) {
          if (row.workspaceId !== undefined && row.workspaceId !== workspaceId)
            throw createApiServiceError(
              'Clockify returned a revision for a different workspace.'
            );
          if (feedIds.has(row.id))
            throw createApiServiceError(
              'Clockify repeated a time entry across pages; the change feed could not be fully read.'
            );
          feedIds.add(row.id);
          const updatedAt = row.auditMetadata.updatedAt ?? row.auditMetadata.createdAt;
          const time = Date.parse(updatedAt);
          if (time < lower || time > until) continue;
          const payload = {
            workspaceId,
            entryId: row.id,
            userId: row.userId ?? null,
            projectId: row.projectId ?? null,
            description: row.description ?? null,
            createdAt: row.auditMetadata.createdAt,
            updatedAt
          };
          const idempotencyKey = eventId(payload);
          if (seen.has(idempotencyKey) || events.has(idempotencyKey)) continue;
          if (time >= keepFrom) seen.set(idempotencyKey, time);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }

        if (records.length === pageSize) {
          // A full page, even in a one-second range, needs another page to prove completion.
          lastPageIds = records.map(row => row.id);
          const key = pageKey(lastPageIds);
          if (recentPages.has(key))
            throw createApiServiceError(
              'Clockify repeated a full page of time entry revisions.'
            );
          recentPages.add(key);
          page++;
          continue;
        }
        feed = feed === 'created' ? 'updated' : null;
        page = 1;
        recentPages = new Set();
        lastPageIds = [];
        feedIds = new Set();
      }
      return {
        events: [...events.values()],
        updatedState: {
          workspaceId,
          dataRegion,
          startedAt: state.startedAt,
          through: feed === null ? until : state.through,
          seen: Object.fromEntries(
            feed === null ? [...seen].filter(([, time]) => time >= keepFrom) : seen
          ),
          ...(feed === null
            ? {}
            : {
                pending: {
                  until,
                  feed,
                  page,
                  lastPageIds,
                  recentPages: [...recentPages].slice(-pageHistoryLimit)
                }
              })
        }
      };
    }
  })
  .routingMatchers(async ctx =>
    (await listWorkspaces(ctx)).map(workspace => ({ workspaceId: workspace.id }))
  )
  .build();

export const timeEntryChanged = SlateTrigger.create(spec, {
  key: 'time_entry_changed',
  name: 'Time Entry Changed',
  description: 'A new or revised time entry was observed in Clockify.'
})
  .triggerGroup(timeEntryChanges)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['workspaceId', 'entryId', 'userId', 'projectId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'time_entry.changed',
    id: eventId(input),
    output: input
  }))
  .build();
