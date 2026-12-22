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
import { spec } from '../spec';

const pageSize = 1000;
const maxPages = 5;
const overlapMs = 30 * 60_000;
const maxSeen = 10_000;
const status = z.enum(['completed', 'stopped']);
const timestamp = z.iso.datetime({ offset: true });
const jobId = z.string().regex(/^[1-9]\d*$/);
const pageSchema = z.object({
  result: z
    .array(
      z.object({
        job_id: z.union([z.int().positive(), jobId]),
        agent_id: z.string().min(1),
        status: z.string(),
        completed_at: timestamp.nullish(),
        stopped_at: timestamp.nullish()
      })
    )
    .max(pageSize),
  total: z.int().nonnegative(),
  offset: z.int().nonnegative(),
  returned: z.int().nonnegative()
});
const eventSchema = z.object({
  jobId,
  agentId: z.string().min(1),
  status,
  finishedAt: timestamp
});
const checkpoint = z
  .object({
    startedAt: z.int().nonnegative(),
    checkedAt: z.int().nonnegative(),
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(state => state.startedAt <= state.checkedAt);

async function listJobs(token: string, offset: number) {
  const url = new URL('https://api.agenty.com/v2/jobs');
  url.search = new URLSearchParams({
    offset: String(offset),
    limit: String(pageSize),
    sort: 'created_at',
    order: 'desc'
  }).toString();
  // Keep raw upstream metadata out of the tool client's HTTP traces.
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json', 'X-Agenty-ApiKey': token },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  }).catch(() => {
    throw createApiServiceError('Could not read the Agenty jobs API.');
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw createApiServiceError('The Agenty jobs API rejected the request.', {
      upstreamStatus: response.status
    });
  }
  const data: unknown = await response.json().catch(() => {
    throw createApiServiceError('Agenty returned invalid job JSON.');
  });
  return parseWithServiceError(pageSchema, data, 'Agenty returned an invalid jobs page.');
}

export const jobEvents = triggerGroup(spec, {
  key: 'job_events',
  name: 'Job Events',
  eventSchema
})
  .routingMatchers(async ctx => [
    { credentialScope: createHash('sha256').update(ctx.auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const state = parseWithServiceError(
        checkpoint.nullish(),
        ctx.input.state,
        'The saved Agenty job checkpoint is invalid.'
      );
      const now = Date.now();
      if (state && now < state.checkedAt) return { events: [] };
      const startedAt = state?.startedAt ?? now;
      const from = Math.max(startedAt, (state?.checkedAt ?? now) - overlapMs);
      const seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      const readIds = new Set<string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let offset = 0;
      let total: number | undefined;

      for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
        const page = await listJobs(ctx.auth.token, offset);
        if (page.offset !== offset || page.returned !== page.result.length) {
          throw createApiServiceError('Agenty returned inconsistent job pagination.');
        }
        if (total !== undefined && page.total !== total) {
          throw createApiServiceError('The Agenty job list changed during pagination.');
        }
        total = page.total;
        for (const row of page.result) {
          const idempotencyKey = String(row.job_id);
          if (readIds.has(idempotencyKey)) {
            throw createApiServiceError(
              'The Agenty job list repeated a job during pagination.'
            );
          }
          readIds.add(idempotencyKey);
          const terminal = status.safeParse(row.status);
          if (!terminal.success) continue;
          const finishedAt = terminal.data === 'stopped' ? row.stopped_at : row.completed_at;
          if (!finishedAt) continue;
          const at = Date.parse(finishedAt);
          if (at <= startedAt || at < from || at > now) continue;
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({
            idempotencyKey,
            payload: {
              jobId: idempotencyKey,
              agentId: row.agent_id,
              status: terminal.data,
              finishedAt
            }
          });
        }
        offset += page.returned;
        if (offset >= page.total) break;
        if (!page.returned) {
          throw createApiServiceError('Agenty job pagination did not advance.');
        }
      }

      return {
        events,
        updatedState: {
          startedAt,
          checkedAt: now,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: now - overlapMs,
            maxEntries: maxSeen,
            onOverflow: () => {
              throw createApiServiceError('Agenty job deduplication reached its saved limit.');
            }
          })
        }
      };
    }
  })
  .build();

export const jobFinished = SlateTrigger.create(spec, {
  key: 'job_finished',
  name: 'Job Finished',
  description: 'An Agenty job completed or was stopped.'
})
  .triggerGroup(jobEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['jobId', 'agentId', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({ type: `job.${input.status}`, id: input.jobId, output: input }))
  .build();
