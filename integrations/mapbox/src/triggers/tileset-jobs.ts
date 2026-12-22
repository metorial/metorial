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
import { MapboxClient } from '../lib/client';
import { spec } from '../spec';

const limit = 100;
const pagesPerPoll = 4;
const pendingLimit = 1000;
const reportLimit = 2000;
const cursorHistoryLimit = 32;
const overlap = 3_600_000;
const identifier = z.string().min(1).max(128);
const tilesetId = z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{1,32}$/);
const selection = z.object({
  tilesetId: tilesetId.describe(
    'Tileset ID in username.name format. Use Manage Tilesets → List to find it.'
  )
});
const terminal = z.enum(['success', 'failed', 'superseded']);
const millis = z.number().int().min(0).max(8_640_000_000_000_000);
const job = z.object({
  id: identifier,
  tilesetId,
  stage: z.enum(['queued', 'processing', ...terminal.options]),
  created: millis,
  published: millis.nullish()
});
const event = z.object({
  jobId: identifier,
  tilesetId,
  status: terminal,
  createdAt: z.iso.datetime(),
  publishedAt: z.iso.datetime().nullable()
});
const cursor = z.string().min(1).max(512);
const checkpoint = z.object({
  tilesetId,
  activatedAt: millis,
  through: millis,
  pending: z.array(identifier).max(pendingLimit),
  seen: z.array(seenEntrySchema).max(reportLimit),
  scan: z
    .object({
      until: millis,
      next: cursor,
      cursors: z.array(cursor).max(cursorHistoryLimit)
    })
    .nullable()
});
type Event = z.infer<typeof event>;
const eventId = (item: Event) => `${item.tilesetId}:${item.jobId}:${item.status}`;

export const tilesetJobs = triggerGroup(spec, {
  key: 'tileset_jobs',
  name: 'Mapbox Tileset Jobs',
  description: 'Watch publish jobs on a selected Mapbox Tiling Service v1 tileset.',
  selectionSchema: selection,
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { tilesetId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Choose a Mapbox Tiling Service v1 tileset to watch.'
      );
      if (tilesetId.split('.')[0] !== ctx.config.username)
        throw createApiServiceError(
          'The selected tileset must belong to the connected Mapbox account.'
        );
      const now = Date.now();
      const state =
        ctx.input.state === null
          ? { tilesetId, activatedAt: now, through: now, pending: [], seen: [], scan: null }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Mapbox tileset job checkpoint.'
            );
      const until = state.scan?.until ?? now;
      if (
        state.tilesetId !== tilesetId ||
        state.activatedAt > state.through ||
        (state.scan && state.through > until)
      )
        throw createApiServiceError(
          'The tileset job checkpoint does not match the selected tileset.'
        );
      if (state.through > now || until > now) return { events: [] };
      const client = new MapboxClient({
        token: ctx.auth.token,
        username: ctx.config.username
      });
      const pending = new Set(state.pending);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const earliest = Math.max(state.activatedAt, state.through - overlap);
      const cursors = new Set(state.scan?.cursors);
      let next = state.scan?.next ?? null;
      if (next !== null) cursors.add(next);
      const events: { payload: Event; idempotencyKey: string }[] = [];
      for (let pageIndex = 0; pageIndex < pagesPerPoll; pageIndex++) {
        const page = await client.listTilesetJobsPage(tilesetId, { limit, start: next });
        const rows = parseWithServiceError(
          z.array(job).max(limit),
          page.rows,
          'Mapbox returned invalid tileset publish jobs.'
        );
        const ids = new Set<string>();
        for (const row of rows) {
          if (row.tilesetId !== tilesetId || ids.has(row.id))
            throw createApiServiceError('Mapbox returned unexpected job identities.');
          ids.add(row.id);
          if (row.created > until) continue;
          const key = seenEntryKey(row.id);
          if (seen.has(key)) continue;
          if (row.stage === 'queued' || row.stage === 'processing') {
            pending.add(row.id);
            continue;
          }
          // Failed and superseded jobs have no reliable completion timestamp.
          // Emit older jobs only if previously observed while still pending.
          const wasPending = pending.delete(row.id);
          if (!wasPending && row.created <= earliest) continue;
          const payload: Event = {
            jobId: row.id,
            tilesetId,
            status: row.stage,
            createdAt: new Date(row.created).toISOString(),
            publishedAt:
              row.stage === 'success' && row.published
                ? new Date(row.published).toISOString()
                : null
          };
          seen.set(key, { key, at: Math.max(row.created, state.through) });
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        next = page.next;
        if (next === null) break;
        assertNewPageToken(cursors, next, () =>
          createApiServiceError('Mapbox repeated a tileset job continuation cursor.')
        );
      }
      if (pending.size > pendingLimit)
        ctx.warn({
          message: 'Mapbox tileset polling can track at most 1,000 pending jobs per tileset.',
          reason: 'mapbox_tileset_job_pending_limit'
        });
      const through = next === null ? until : state.through;
      return {
        events,
        updatedState: {
          ...state,
          // Retain the completed boundary until the entire unordered list has
          // been consumed. A continued scan keeps its original upper bound.
          through,
          pending: [...pending].slice(0, pendingLimit),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: Math.max(state.activatedAt, through - overlap),
            maxEntries: reportLimit,
            onOverflow: () =>
              ctx.warn({
                message: 'Mapbox tileset polling reached its 2,000-job deduplication limit.',
                reason: 'mapbox_tileset_job_seen_limit'
              })
          }),
          scan:
            next === null
              ? null
              : {
                  until,
                  next,
                  cursors: [...cursors].slice(-cursorHistoryLimit)
                }
        }
      };
    }
  })
  .routingMatchers(async ({ config }) => [{ username: config.username }])
  .build();

export const tilesetJobTriggers = terminal.options.map(status =>
  SlateTrigger.create(spec, {
    key: `tileset_job_${status === 'success' ? 'succeeded' : status}`,
    name: `Tileset Job ${status === 'success' ? 'Succeeded' : status === 'failed' ? 'Failed' : 'Superseded'}`,
    description: `A Mapbox tileset publish job ${status === 'success' ? 'succeeded' : status === 'failed' ? 'failed' : 'was superseded by a newer job'}.`
  })
    .triggerGroup(tilesetJobs)
    .input(event)
    .output(event)
    .eventAttributes(['jobId', 'tilesetId', 'status'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.status === status;
    })
    .map(async ({ input }) => ({
      type: `tileset_job.${status}`,
      id: eventId(input),
      output: input
    }))
    .build()
);
