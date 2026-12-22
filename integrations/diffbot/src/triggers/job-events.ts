import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const maxJobs = 10_000;
const maxMarkers = 20_000;
const retainMs = 7 * 24 * 60 * 60_000;
const jobType = z.enum(['crawl', 'bulk']);
const jobRef = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const jobsSchema = z.object({
  jobs: z
    .array(
      z.object({
        name: z.string().min(1),
        type: z.string(),
        jobStatus: z.union([z.object({ status: z.int() }), z.string()]),
        jobCreationTimeUTC: z.int().nonnegative(),
        jobCompletionTimeUTC: z.int().nonnegative().optional()
      })
    )
    .max(maxJobs)
});
const eventSchema = z.object({
  jobRef,
  jobType,
  statusCode: z.literal(9),
  createdAtUnixSeconds: z.int().nonnegative(),
  completedAtUnixSeconds: z.int().positive().nullable()
});
type JobEvent = z.infer<typeof eventSchema>;
const checkpoint = z.object({
  checkedAt: z.int().nonnegative(),
  completed: z
    .array(z.object({ ref: jobRef, lastSeenAt: z.int().nonnegative() }))
    .max(maxMarkers)
});

async function listJobStatuses(token: string) {
  const url = new URL('https://api.diffbot.com/v3/bulk');
  // Diffbot's Bulk Management API documents token query authentication only.
  url.searchParams.set('token', token);
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  }).catch(() => {
    throw createApiServiceError('Could not read the Diffbot job status API.');
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw createApiServiceError('The Diffbot job status API rejected the request.', {
      upstreamStatus: response.status
    });
  }
  const data: unknown = await response.json().catch(() => {
    throw createApiServiceError('Diffbot returned invalid job status JSON.');
  });
  // The provider exposes no field projection here. Drop unrelated metadata before
  // returning, and never attach the raw response or URL to diagnostics.
  return parseWithServiceError(
    jobsSchema,
    data,
    'Diffbot returned an invalid job list or more than 10,000 jobs.'
  );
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
        'The saved Diffbot job checkpoint is invalid.'
      );
      const { jobs } = await listJobStatuses(ctx.auth.token);
      const now = Date.now();
      const completed = new Map(
        state?.completed
          .filter(marker => marker.lastSeenAt >= now - retainMs)
          .map(marker => [marker.ref, marker.lastSeenAt])
      );
      const events: { payload: JobEvent; idempotencyKey: string }[] = [];

      for (const row of jobs) {
        const type = jobType.safeParse(row.type);
        if (!type.success) continue;
        const ref = createHash('sha256')
          .update(
            JSON.stringify(['diffbot-job-v1', type.data, row.name, row.jobCreationTimeUTC])
          )
          .digest('base64url');
        const alreadyCompleted = completed.has(ref);
        const isCompleted = typeof row.jobStatus !== 'string' && row.jobStatus.status === 9;
        // Keep a completion marked even if the same job is restarted.
        if (alreadyCompleted || isCompleted) completed.set(ref, now);
        // Skips the old history of another account after a token replacement.
        const finishedLongAgo =
          !!row.jobCompletionTimeUTC &&
          row.jobCompletionTimeUTC * 1000 < (state?.checkedAt ?? now) - 24 * 60 * 60_000;
        if (state && !alreadyCompleted && isCompleted && !finishedLongAgo) {
          events.push({
            idempotencyKey: ref,
            payload: {
              jobRef: ref,
              jobType: type.data,
              statusCode: 9,
              createdAtUnixSeconds: row.jobCreationTimeUTC,
              completedAtUnixSeconds: row.jobCompletionTimeUTC || null
            }
          });
        }
      }

      if (completed.size > maxMarkers) {
        throw createApiServiceError('Diffbot job deduplication reached its saved limit.');
      }
      return {
        events,
        updatedState: {
          checkedAt: now,
          completed: [...completed].map(([ref, lastSeenAt]) => ({ ref, lastSeenAt }))
        }
      };
    }
  })
  .build();

export const jobCompleted = SlateTrigger.create(spec, {
  key: 'job_completed',
  name: 'Job Completed',
  description: 'A Diffbot crawl or bulk job completed with no repeat scheduled.'
})
  .triggerGroup(jobEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['jobType', 'jobRef', 'statusCode'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: `${input.jobType}.completed`,
    id: input.jobRef,
    output: input
  }))
  .build();
