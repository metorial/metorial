import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const timestamp = z.string().datetime({ offset: true });
const changeType = z.enum(['created', 'updated']);
const eventSchema = z.object({
  change: changeType,
  jobId: z.string().uuid(),
  jobName: z.string().nullish(),
  jobNumber: z.string().nullish(),
  milestone: z.string().nullish(),
  createdAt: timestamp,
  updatedAt: timestamp
});
const rowSchema = z.object({
  id: z.string().uuid(),
  jobName: z.string().nullish(),
  jobNumber: z.string().nullish(),
  currentMilestone: z.string().nullish(),
  createdDate: timestamp,
  modifiedDate: timestamp
});
const pageSchema = z.object({
  count: z.number().int().nonnegative(),
  pageStartIndex: z.number().int().nonnegative(),
  items: z.array(rowSchema)
});
const time = z.number().int().nonnegative().max(253_402_300_799_000);
const anchorSchema = z.object({
  offset: z.number().int().positive(),
  jobId: z.string().uuid(),
  at: time
});
const checkpoint = z
  .object({
    started: time,
    through: time,
    seen: z.array(seenEntrySchema).max(4000),
    scan: z
      .object({ until: time, change: changeType, anchor: anchorSchema.optional() })
      .optional()
  })
  .refine(
    value =>
      value.started <= value.through && (!value.scan || value.scan.until > value.through)
  );
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const keyOf = (event: z.infer<typeof eventSchema>) =>
  `${event.jobId}:${event.change}:${event.change === 'created' ? event.createdAt : event.updatedAt}`;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const pageSize = 25;
const pageBudget = 20;
const overlap = 15 * 60_000;

// https://apidocs.acculynx.com/reference/getjobs
export const jobChanges = triggerGroup(spec, {
  key: 'job_changes',
  name: 'Job Changes',
  description: 'Watch jobs created or updated in AccuLynx.',
  eventSchema
})
  .routingMatchers(async ctx =>
    ctx.auth?.token ? [{ credential: fingerprint(ctx.auth.token) }] : []
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!ctx.auth?.token) throw createApiServiceError('Connect an AccuLynx API key.');
      const now = Date.now();
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { started: now, through: now, seen: [] }
        };
      }
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid AccuLynx polling checkpoint.'
      );
      const until = state.scan?.until ?? Math.min(now - 60_000, state.through + 60 * 60_000);
      if (until <= state.through) return { events: [] };
      const since = Math.max(state.started, state.through - overlap);
      // The provider filters on calendar dates in an unstated timezone. Pad both
      // sides and apply the exact window below.
      const startDate = day(since - 86_400_000);
      const endDate = day(until - 1 + 86_400_000);
      const client = new Client(ctx.auth);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const emit = (payload: z.infer<typeof eventSchema>, at: number) => {
        const idempotencyKey = keyOf(payload);
        const key = seenEntryKey(idempotencyKey);
        if (seen.has(key)) return;
        seen.set(key, { key, at });
        events.push({ payload, idempotencyKey });
      };
      let change: z.infer<typeof changeType> | undefined = state.scan?.change ?? 'created';
      let anchor = state.scan?.anchor;
      for (let page = 0; change && page < pageBudget; page++) {
        const field = change === 'created' ? 'createdDate' : 'modifiedDate';
        const offset = anchor ? anchor.offset - 1 : 0;
        let result: z.infer<typeof pageSchema>;
        try {
          result = parseWithServiceError(
            pageSchema,
            await client.listJobChangePage({
              pageSize,
              pageStartIndex: offset,
              startDate,
              endDate,
              dateFilterType: change === 'created' ? 'CreatedDate' : 'ModifiedDate'
            }),
            'AccuLynx returned an invalid job change page.'
          );
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 429 && page > 0) {
            ctx.warn('acculynx_job_change_rate_limited');
            break;
          }
          if (!anchor || status !== 416) throw error;
          ctx.warn('acculynx_job_change_offset_out_of_range');
          anchor = undefined;
          continue;
        }
        const nextOffset = offset + result.items.length;
        if (result.pageStartIndex !== offset || result.items.length > pageSize)
          throw createApiServiceError('AccuLynx did not honor the job pagination parameters.');
        if (anchor) {
          const first = result.items[0];
          if (
            !first ||
            first.id.toLowerCase() !== anchor.jobId ||
            Date.parse(first[field]) !== anchor.at
          ) {
            // Offset pagination has no snapshot token. Never jump past a
            // displaced boundary; restart the current source and deduplicate.
            ctx.warn('acculynx_job_change_page_boundary_changed');
            anchor = undefined;
            continue;
          }
        }
        if (nextOffset > result.count)
          throw createApiServiceError('AccuLynx returned an inconsistent matching job count.');
        const ids = new Set<string>(anchor ? [anchor.jobId] : []);
        let previousTime = anchor?.at ?? Number.POSITIVE_INFINITY;
        let last = anchor;
        for (const job of result.items.slice(anchor ? 1 : 0)) {
          const created = Date.parse(job.createdDate);
          const updated = Date.parse(job.modifiedDate);
          const at = change === 'created' ? created : updated;
          const jobId = job.id.toLowerCase();
          if (
            !Number.isFinite(created) ||
            !Number.isFinite(updated) ||
            at > previousTime ||
            ids.has(jobId)
          )
            throw createApiServiceError('AccuLynx returned duplicate or out-of-order jobs.');
          previousTime = at;
          ids.add(jobId);
          last = { offset: nextOffset, jobId, at };
          if (at < since || at >= until || (change === 'updated' && created === updated))
            continue;
          emit(
            {
              change,
              jobId,
              jobName: job.jobName,
              jobNumber: job.jobNumber,
              milestone: job.currentMilestone,
              createdAt: new Date(created).toISOString(),
              updatedAt: new Date(updated).toISOString()
            },
            at
          );
        }
        if (previousTime < since || nextOffset === result.count) {
          change = change === 'created' ? 'updated' : undefined;
          anchor = undefined;
        } else {
          if (!last || nextOffset <= (anchor?.offset ?? 0))
            throw createApiServiceError('AccuLynx returned an incomplete job change page.');
          anchor = last;
        }
      }
      const through = change ? state.through : until;
      return {
        events,
        updatedState: {
          ...state,
          through,
          scan: change ? { until, change, anchor } : undefined,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - overlap,
            maxEntries: 4000,
            onOverflow: dropped => ctx.warn(`acculynx_job_change_dedup_limit: ${dropped}`)
          })
        }
      };
    }
  })
  .build();

export const jobTriggers = eventSchema.shape.change.options.map(change => {
  const schema = eventSchema.extend({ change: z.literal(change) });
  return SlateTrigger.create(spec, {
    key: `job_${change}`,
    name: change === 'created' ? 'Job Created' : 'Job Updated'
  })
    .triggerGroup(jobChanges)
    .input(schema)
    .output(schema)
    .matches(payload => schema.safeParse(payload).success)
    .eventAttributes(['jobId', 'milestone'])
    .map(async ctx => ({
      type: `job.${change}`,
      id: keyOf(ctx.input),
      output: ctx.input
    }))
    .build();
});
