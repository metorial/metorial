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
import { TomTomClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 10;
const overlap = 3_600_000;
const day = 86_400_000;
const dateTime = z.iso.datetime({ offset: true });
const terminal = z.enum(['DONE', 'ERROR', 'REJECTED', 'CANCELLED']);
const job = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  type: z.string().min(1),
  state: terminal,
  createdAt: dateTime,
  completedAt: dateTime
});
const jobsPage = z.object({
  content: z.array(job).max(pageSize),
  number: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  totalElements: z.number().int().nonnegative()
});
const event = job.omit({ id: true, type: true }).extend({
  jobId: z.string(),
  jobType: z.string()
});
const checkpoint = z.object({
  activatedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(pageLimit * pageSize)
});
type Event = z.infer<typeof event>;
const eventId = (item: Event) => `${item.jobId}:${item.state}`;
const connection = (token: string) => ({
  credentialId: createHash('sha256').update(token).digest('hex')
});
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'tomtom_traffic_stats_poll' });
const utcDate = (time: number) => new Date(time).toISOString().slice(0, 10);

export const trafficStatsJobs = triggerGroup(spec, {
  key: 'traffic_stats_jobs',
  name: 'Traffic Stats Jobs',
  description: 'Watch completed jobs created in your TomTom Traffic Stats account.',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      const state =
        ctx.input.state === null
          ? { activatedAt: now, through: now, seen: [] }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid TomTom Traffic Stats checkpoint.'
            );
      if (state.activatedAt > state.through)
        throw pollError('The saved Traffic Stats checkpoint is invalid.');
      if (now < state.through) return { events: [] };
      // Bound the lookback and preserve a short overlap for delayed indexing.
      // UTC day filters are inclusive; filter the actual finish times locally.
      const earliest = Math.max(state.activatedAt, state.through - overlap, now - day);
      if (state.through < now - day)
        ctx.warn({
          message: 'TomTom Traffic Stats polling can recover at most the last 24 hours.',
          reason: 'tomtom_traffic_stats_lookback_exceeded'
        });
      const client = new TomTomClient(ctx.auth);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const ids = new Set<number>();
      const events: { payload: Event; idempotencyKey: string }[] = [];
      let total: number | undefined;
      let pages: number | undefined;
      for (let index = 0; index < pageLimit; index++) {
        const page = parseWithServiceError(
          jobsPage,
          await client.searchTrafficStatsJobs({
            completedAfter: utcDate(earliest),
            completedBefore: utcDate(now),
            state: terminal.options.join(','),
            pageIndex: index,
            perPage: pageSize
          }),
          'TomTom returned an invalid Traffic Stats job page.'
        );
        total ??= page.totalElements;
        pages ??= page.totalPages;
        if (pages > pageLimit || total > pageSize * pageLimit)
          throw pollError('The Traffic Stats window exceeds ten pages of jobs.');
        if (page.number !== index || page.totalPages !== pages || page.totalElements !== total)
          throw pollError('Traffic Stats job pagination changed during polling.');
        for (const { id, type, ...job } of page.content) {
          if (ids.has(id))
            throw pollError('TomTom returned a duplicate job in the search window.');
          ids.add(id);
          const at = Date.parse(job.completedAt);
          if (at <= state.activatedAt || at < earliest || at > now) continue;
          const payload = { ...job, jobId: String(id), jobType: type };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }
        if (index + 1 >= pages) {
          if (ids.size !== total)
            throw pollError('TomTom did not return every job in the search window.');
          return {
            events,
            updatedState: {
              activatedAt: state.activatedAt,
              through: now,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: now - overlap,
                maxEntries: pageLimit * pageSize,
                onOverflow: () => {
                  throw pollError('Traffic Stats deduplication limit exceeded.');
                }
              })
            }
          };
        }
      }
      throw pollError('The Traffic Stats window exceeds ten pages of jobs.');
    }
  })
  .routingMatchers(async ({ auth }) => [connection(auth.token)])
  .build();

export const trafficStatsJobTriggers = [true, false].map(success =>
  SlateTrigger.create(spec, {
    key: success ? 'traffic_stats_job_completed' : 'traffic_stats_job_unsuccessful',
    name: success ? 'Traffic Stats Job Completed' : 'Traffic Stats Job Unsuccessful',
    description: success
      ? 'A TomTom Traffic Stats job completed successfully.'
      : 'A TomTom Traffic Stats job failed, was rejected, or was cancelled.'
  })
    .triggerGroup(trafficStatsJobs)
    .input(event)
    .output(event)
    .eventAttributes(['jobId', 'jobType', 'state'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && (parsed.data.state === 'DONE') === success;
    })
    .map(async ({ input }) => ({
      type: `traffic_stats_job.${success ? 'completed' : 'unsuccessful'}`,
      id: eventId(input),
      output: input
    }))
    .build()
);
