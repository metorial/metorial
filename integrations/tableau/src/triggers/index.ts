import {
  buildApiServiceError,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { normalizeServerUrl } from '../lib/connection';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const HOUR_MS = 60 * 60 * 1000;
const OVERLAP_MS = 30 * 60 * 1000;
const SETTLE_MS = 60 * 1000;
const PAGE_SIZE = 100;
const PAGES_PER_POLL = 5;
const MAX_SEEN = 5_000;
const MAX_SCAN_ROWS = 5_000;
const timestamp = z.iso.datetime({ offset: true });
const status = z.enum(['Success', 'Failed']);
const jobType = z.enum(['refresh_extracts', 'increment_extracts']);
const backgroundJobSchema = z.object({
  id: z.guid(),
  jobType: z.string(),
  status: z.string(),
  createdAt: timestamp,
  startedAt: timestamp.nullish(),
  endedAt: timestamp.nullish()
});
const outputSchema = z.object({
  siteId: z.guid(),
  jobId: z.guid(),
  jobType,
  status,
  createdAt: timestamp,
  startedAt: timestamp.nullable(),
  endedAt: timestamp
});
const eventSchema = outputSchema.extend({ serverUrl: z.url() });
type RefreshEvent = z.infer<typeof eventSchema>;
const eventId = (event: RefreshEvent) => `${event.serverUrl}:${event.siteId}:${event.jobId}`;
const integer = z.int().nonnegative();
const positiveInt = z.int().positive();
const responseInt = z.union([
  integer,
  z.string().regex(/^\d+$/).transform(Number).pipe(integer)
]);
const pagingSchema = z.object({
  pageSize: positiveInt.max(PAGE_SIZE),
  totalAvailable: integer.optional(),
  jobIds: z.array(backgroundJobSchema.shape.id).max(MAX_SCAN_ROWS)
});
const stateSchema = z.object({
  identity: z.string().min(1),
  startedAt: integer.default(0),
  checkpoint: integer,
  scan: z
    .object({ from: integer, to: integer, page: positiveInt, paging: pagingSchema.optional() })
    .optional(),
  seen: z.array(seenEntrySchema).max(MAX_SEEN)
});
const pageSchema = z.object({
  pagination: z.object({
    pageNumber: responseInt.pipe(positiveInt),
    pageSize: responseInt.pipe(positiveInt),
    totalAvailable: responseInt.optional()
  }),
  backgroundJobs: z
    .object({ backgroundJob: z.array(backgroundJobSchema).optional() })
    .optional()
});
const filterTimestamp = (time: number) => new Date(time).toISOString().replace('.000Z', 'Z');

const connectionIdentity = (
  config: { serverUrl?: unknown },
  auth: { siteId: string; serverUrl?: string }
) => ({
  serverUrl: normalizeServerUrl(
    auth.serverUrl ?? (typeof config.serverUrl === 'string' ? config.serverUrl : '')
  ),
  siteId: parseWithServiceError(
    outputSchema.shape.siteId,
    auth.siteId,
    'Tableau authentication did not provide a valid site ID. Reconnect Tableau.',
    { reason: 'tableau_refresh_site_invalid' }
  )
});

export const extractRefreshEvents = triggerGroup(spec, {
  key: 'extract_refresh_events',
  name: 'Extract Refresh Jobs',
  description:
    'Checks recently completed Tableau extract refresh jobs on the connected site every 15 minutes.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      try {
        const { serverUrl, siteId } = connectionIdentity(ctx.config, ctx.auth);
        const client = createClient(ctx.config, ctx.auth);
        const identity = JSON.stringify([serverUrl, siteId]);
        const now = Math.floor((Date.now() - SETTLE_MS) / 1000) * 1000;
        const saved = stateSchema.safeParse(ctx.input.state);
        if (ctx.input.state != null && !saved.success) {
          ctx.warn({
            reason: 'tableau_refresh_state_invalid',
            message: 'Recording a new extract job baseline.'
          });
        }
        const previous =
          saved.success && saved.data.identity === identity ? saved.data : undefined;
        // The first check only records the start time.
        if (!previous) {
          return {
            events: [],
            updatedState: { identity, startedAt: now, checkpoint: now, seen: [] }
          };
        }
        const { startedAt } = previous;
        const checkpoint = Math.min(previous.checkpoint, now);
        const scan = previous.scan;
        const resumable = scan && scan.to <= now && scan.from < scan.to;
        const from = resumable ? scan.from : Math.max(startedAt, checkpoint - OVERLAP_MS);
        const to = resumable ? scan.to : Math.min(now, checkpoint + HOUR_MS);
        const reported = new Map(previous.seen.map(({ key, at }) => [key, at]));
        const events: { payload: RefreshEvent; idempotencyKey: string }[] = [];
        // Tableau supports offset pages and timestamp sorts, but not a unique job ID sort:
        // https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_concepts_filtering_and_sorting.htm
        const savedPaging = resumable ? scan.paging : undefined;
        const jobIds = new Set(savedPaging?.jobIds);
        const resumePage =
          resumable &&
          savedPaging &&
          jobIds.size === (scan.page - 1) * savedPaging.pageSize &&
          jobIds.size === savedPaging.jobIds.length;
        let paging: Omit<z.infer<typeof pagingSchema>, 'jobIds'> | undefined = resumePage
          ? savedPaging
          : undefined;
        // Older saved scans did not record checked IDs. Restart their window from page one.
        if (!resumePage) jobIds.clear();
        let nextPage: number | undefined = resumePage ? scan.page : 1;
        let restart = false;
        // Tableau applies only the last clause for a repeated field, so createdAt bounds the
        // window from above. Completion times at or after `to` are skipped below.
        // https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_concepts_filtering_and_sorting.htm
        const filter = `jobType:in:[refresh_extracts,increment_extracts],completedAt:gte:${filterTimestamp(from)},createdAt:lt:${filterTimestamp(to)}`;

        for (let pages = 0; nextPage !== undefined && pages < PAGES_PER_POLL; pages += 1) {
          const pageNumber: number = nextPage;
          const response = await client.queryJobs({
            pageSize: PAGE_SIZE,
            pageNumber,
            filter,
            sort: 'completedAt:asc,createdAt:asc'
          });
          const { backgroundJobs, pagination } = parseWithServiceError(
            pageSchema,
            response,
            'Tableau returned an invalid extract job page.',
            { reason: 'tableau_refresh_job_page_invalid' }
          );
          const { pageSize, totalAvailable } = pagination;
          const jobs = backgroundJobs?.backgroundJob ?? [];
          const ids = new Set(jobs.map(job => job.id.toLowerCase()));
          const total = totalAvailable ?? paging?.totalAvailable;
          const offset = (pageNumber - 1) * pageSize;
          const expected =
            total === undefined ? undefined : Math.min(pageSize, total - offset);
          if (
            pagination.pageNumber !== pageNumber ||
            pageSize > PAGE_SIZE ||
            (paging && pageSize !== paging.pageSize) ||
            (paging?.totalAvailable !== undefined && total !== paging.totalAvailable) ||
            jobIds.size !== offset ||
            jobs.length > pageSize ||
            (expected !== undefined && jobs.length !== expected) ||
            ids.size !== jobs.length ||
            [...ids].some(id => jobIds.has(id))
          ) {
            // A tied timestamp can move a row across pages, repeating it while hiding a
            // different row. Restart the exact window, retaining event deduplication only.
            restart = true;
            paging = undefined;
            nextPage = 1;
            ctx.warn({
              reason: 'tableau_refresh_poll_pagination_changed',
              message:
                'Tableau job pages changed during the scan. The same window will restart on the next check.'
            });
            break;
          }
          if ((total ?? 0) > MAX_SCAN_ROWS || jobIds.size + jobs.length > MAX_SCAN_ROWS) {
            throw createApiServiceError(
              'Too many Tableau jobs in the current window to verify pagination completeness.',
              { reason: 'tableau_refresh_poll_scan_limit' }
            );
          }
          for (const id of ids) jobIds.add(id);
          for (const job of jobs) {
            const outcome = status.safeParse(job.status);
            const kind = jobType.safeParse(job.jobType);
            if (!outcome.success || !kind.success || !job.endedAt) continue;
            const at = Date.parse(job.endedAt);
            if (at < from || at >= to) continue;
            const payload: RefreshEvent = {
              serverUrl,
              siteId,
              jobId: job.id,
              jobType: kind.data,
              status: outcome.data,
              createdAt: job.createdAt,
              startedAt: job.startedAt ?? null,
              endedAt: job.endedAt
            };
            const idempotencyKey = eventId(payload);
            const key = seenEntryKey(idempotencyKey);
            if (reported.has(key)) continue;
            reported.set(key, at);
            events.push({ payload, idempotencyKey });
          }
          // With a total, the last page must bring the distinct count to that total.
          // When Tableau doesn't supply it, the first short page ends the scan.
          const hasMore = total === undefined ? jobs.length === pageSize : jobIds.size < total;
          paging = { pageSize, totalAvailable: total };
          nextPage = hasMore ? pageNumber + 1 : undefined;
        }

        const pending =
          nextPage !== undefined
            ? {
                from,
                to,
                page: nextPage,
                ...(paging && { paging: { ...paging, jobIds: [...jobIds] } })
              }
            : undefined;
        if (pending && !restart) {
          ctx.warn({
            reason: 'tableau_refresh_poll_partial',
            message: 'The current extract job window will continue on the next check.'
          });
        }
        const seen = pruneSeenEntries(
          Array.from(reported, ([key, at]) => ({ key, at })),
          {
            cutoff: pending ? Math.min(from, to - OVERLAP_MS) : to - OVERLAP_MS,
            maxEntries: MAX_SEEN,
            onOverflow: dropped =>
              ctx.warn({
                reason: 'tableau_refresh_seen_overflow',
                message: `${dropped} older extract jobs may be reported again because the recent job limit was reached.`
              })
          }
        );
        return {
          events,
          updatedState: {
            identity,
            startedAt,
            checkpoint: pending ? checkpoint : to,
            scan: pending,
            seen
          }
        };
      } catch (error) {
        throw buildApiServiceError(error, {
          providerLabel: 'Tableau',
          operation: 'read extract refresh jobs',
          reason: 'tableau_refresh_poll_failed'
        });
      }
    }
  })
  .routingMatchers(async ctx => [connectionIdentity(ctx.config, ctx.auth)])
  .build();

const refreshTrigger = (
  key: string,
  name: string,
  outcome: z.infer<typeof status>,
  type: string
) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `${name} on the connected Tableau site.`
  })
    .triggerGroup(extractRefreshEvents)
    .input(eventSchema.extend({ status: z.literal(outcome) }))
    .output(outputSchema)
    .eventAttributes(['siteId', 'jobId', 'jobType', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.status === outcome;
    })
    .map(async ctx => {
      const { serverUrl: _, ...output } = ctx.input;
      return { type, id: eventId(ctx.input), output };
    })
    .build();

export const extractRefreshSucceeded = refreshTrigger(
  'extract_refresh_succeeded',
  'Extract Refresh Succeeded',
  'Success',
  'extract.refresh.succeeded'
);
export const extractRefreshFailed = refreshTrigger(
  'extract_refresh_failed',
  'Extract Refresh Failed',
  'Failed',
  'extract.refresh.failed'
);
