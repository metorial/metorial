import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { jobSchema } from '../lib/models';
import { spec } from '../spec';

const statuses = ['succeeded', 'failed', 'cancelled'] as const;
const terminal = z.enum(statuses);
const output = jobSchema.extend({
  jobType: z.literal('sync'),
  status: terminal,
  lastUpdatedAt: z.string()
});
const second = 1000;
const minute = 60_000;
const overlap = 30 * minute;
const horizon = 60 * minute;
const maxRangeWidth = horizon + overlap + 1;
const rangesPerPoll = 12;
const requestsPerPoll = 75;
const pageSize = 100;
const tiedPageCap = 20;
const epoch = z.number().int().nonnegative().safe();
const endpoint = z.string().min(1);
const scanSchema = z
  .object({
    from: epoch,
    through: epoch,
    width: z.number().int().min(1).max(maxRangeWidth)
  })
  .refine(value => value.from <= value.through);
const stateSchema = z
  .object({
    baseUrl: endpoint,
    activated: epoch,
    through: epoch,
    seen: z.array(z.object({ key: z.string(), at: epoch })).max(20_000),
    scan: scanSchema.optional()
  })
  .refine(
    value =>
      value.through >= value.activated &&
      (!value.scan ||
        (value.scan.through > value.through &&
          value.scan.through <= value.through + horizon &&
          value.scan.from >= Math.max(value.activated + 1, value.through - overlap)))
  );
const eventKey = (job: z.output<typeof output>) =>
  `${job.connectionId}:${job.jobId}:${job.status}`;
const timestamp = (value: string | undefined) => {
  const parsed = Date.parse(value ?? '');
  if (!Number.isFinite(parsed))
    throw createApiServiceError('Airbyte did not return a valid job update timestamp.');
  return parsed;
};

const readRange = async (
  client: Client,
  from: number,
  through: number,
  takeRequest: () => boolean
) => {
  const jobs: { payload: z.output<typeof output>; at: number }[] = [];
  for (const status of statuses) {
    const links = new Set<string>();
    for (let page = 0; page < tiedPageCap; page++) {
      if (!takeRequest()) return undefined;
      const result = await client.listJobs({
        jobType: 'sync',
        status,
        limit: pageSize,
        offset: page * pageSize,
        // Pad by one millisecond, then enforce inclusive bounds locally.
        updatedAtStart: new Date(from - 1).toISOString(),
        updatedAtEnd: new Date(through + 1).toISOString(),
        orderBy: 'updatedAt|ASC'
      });
      // Airbyte sets `next` on every non-empty page, so only a full page can have more.
      // https://github.com/airbytehq/airbyte-platform/blob/main/airbyte-server/src/main/kotlin/io/airbyte/server/apis/publicapi/mappers/PaginationMapper.kt
      const more = result.data.length >= pageSize;
      // Avoid offset pagination on moving update timestamps when a split is possible.
      if (more && from < through) return null;
      for (const job of result.data) {
        if (job.jobType !== 'sync' || job.status !== status) continue;
        const at = timestamp(job.lastUpdatedAt);
        // lastUpdatedAt is cut to whole seconds, while the filters compare full timestamps.
        // https://github.com/airbytehq/airbyte-platform/blob/main/airbyte-server/src/main/kotlin/io/airbyte/server/apis/publicapi/mappers/JobResponseMapper.kt
        if (at <= from - second || at > through) continue;
        jobs.push({
          payload: parseWithServiceError(output, job, 'Invalid Airbyte terminal sync job.'),
          at
        });
      }
      if (!more) break;
      if ((result.next && links.has(result.next)) || page === tiedPageCap - 1)
        throw createApiServiceError(
          'Airbyte could not finish paging one millisecond of sync updates; no checkpoint was advanced.'
        );
      if (result.next) links.add(result.next);
    }
  }
  return jobs;
};

export const syncJobEvents = triggerGroup(spec, {
  key: 'sync_job_events',
  name: 'Sync Job Events',
  description:
    'Watch completed sync jobs in the workspaces your Airbyte application can access.',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { token, baseUrl } = ctx.auth;
      const now = Date.now();
      const saved: z.output<typeof stateSchema> =
        ctx.input.state == null
          ? { baseUrl, activated: now, through: now, seen: [] }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Airbyte sync checkpoint.'
            );
      if (saved.baseUrl !== baseUrl)
        throw createApiServiceError('The Airbyte API instance has changed.');
      if (ctx.input.state == null) return { events: [], updatedState: saved };
      // Leave a short indexing buffer; retry a bounded overlap on every complete window.
      const through =
        saved.scan?.through ?? Math.min(now - 2 * minute, saved.through + horizon);
      if (through <= saved.through) return { events: [] };
      let from = saved.scan?.from ?? Math.max(saved.activated + 1, saved.through - overlap);
      let width = saved.scan?.width ?? through - from + 1;
      const client = new Client({ token, baseUrl });
      const seen = new Map(saved.seen.map(row => [row.key, row.at]));
      const events: { payload: z.output<typeof output>; idempotencyKey: string }[] = [];
      let requests = 0;
      for (let attempt = 0; attempt < rangesPerPoll && from <= through; attempt++) {
        const end = Math.min(through, from + width - 1);
        const rows = await readRange(client, from, end, () => requests++ < requestsPerPoll);
        if (rows === undefined) break;
        if (rows === null) {
          width = Math.floor((end - from + 1) / 2);
          continue;
        }
        for (const { payload, at } of rows) {
          const key = eventKey(payload);
          if (!seen.has(key)) events.push({ payload, idempotencyKey: key });
          seen.set(key, Math.max(at, seen.get(key) ?? 0));
        }
        from = end + 1;
        // Never skip an unfinished prefix. The next poll resumes it at this width.
        width = Math.min(maxRangeWidth, width * 2);
      }
      const complete = from > through;
      const rows = [...seen]
        .filter(([, at]) => at > (complete ? through : saved.through) - overlap - second)
        .map(([key, at]) => ({ key, at }));
      if (rows.length > 20_000) {
        throw createApiServiceError(
          'Airbyte sync checkpoint exceeds the supported overlap size.'
        );
      }
      return {
        events,
        updatedState: {
          baseUrl,
          activated: saved.activated,
          seen: rows,
          through: complete ? through : saved.through,
          ...(complete ? {} : { scan: { from, through, width } })
        }
      };
    }
  })
  .routingMatchers(async ctx => [{ baseUrl: ctx.auth.baseUrl }])
  .build();

export const triggers = (
  [
    ['sync_succeeded', 'Sync Succeeded', 'succeeded'],
    ['sync_failed', 'Sync Failed', 'failed'],
    ['sync_cancelled', 'Sync Cancelled', 'cancelled']
  ] as const
).map(([key, name, status]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(syncJobEvents)
    .input(output)
    .output(output)
    .matches(payload => output.safeParse(payload).data?.status === status)
    .eventAttributes(['connectionId', 'jobId', 'status'])
    .map(async ({ input }) => ({ type: `sync.${status}`, id: eventKey(input), output: input }))
    .build()
);
