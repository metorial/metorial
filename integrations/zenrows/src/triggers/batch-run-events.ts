import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 5;
const maxPending = 1000;
const retainMs = 7 * 24 * 60 * 60_000;
const id = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const terminal = z.enum(['completed', 'failed']);
const stats = z.object({
  total: z.int().nonnegative(),
  completed: z.int().nonnegative(),
  successful: z.int().nonnegative(),
  failed: z.int().nonnegative()
});
const runsPage = z.object({
  runs: z
    .array(
      z.object({
        run_id: id,
        job_id: id,
        run_sequence: z.int().positive(),
        status: z.string(),
        stats,
        updated_at: z.iso.datetime({ offset: true })
      })
    )
    .max(pageSize),
  next_cursor: z.string().min(1).nullish()
});
const jobType = z.enum(['regular', 'scheduled']);
const jobsPage = z.object({
  jobs: z.array(z.object({ job_id: id, type: jobType })).max(pageSize),
  next_cursor: z.string().min(1).nullish()
});
const optionPageToken = z.object({ type: jobType, cursor: z.string().min(1).optional() });
const selectionSchema = z.object({
  jobId: id.describe('The existing ZenRows Batch job whose runs you want to watch.')
});
const eventSchema = z.object({
  jobId: id,
  runId: id,
  runSequence: z.int().positive(),
  status: terminal,
  stats,
  updatedAt: z.iso.datetime({ offset: true })
});
const checkpoint = z.object({
  jobId: id,
  highestSequence: z.int().nonnegative(),
  pending: z.array(z.object({ id, lastSeenAt: z.int().nonnegative() })).max(maxPending)
});

async function readBatchPage(
  token: string,
  params: { cursor?: string; type?: z.infer<typeof jobType>; jobId?: string }
): Promise<unknown> {
  const url = new URL('https://async.api.zenrows.com/v1/jobs');
  if (params.jobId) {
    const jobId = parseWithServiceError(id, params.jobId, 'Select a valid ZenRows Batch job.');
    url.pathname += `/${jobId}/runs`;
  }
  url.searchParams.set('limit', String(pageSize));
  if (params.cursor) url.searchParams.set('cursor', params.cursor);
  if (params.type) url.searchParams.set('type', params.type);
  // Job lists can contain callback details; run lists can contain arbitrary failure text.
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json', 'X-API-Key': token },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  }).catch(() => {
    throw createApiServiceError('Could not read the ZenRows Batch API.');
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw createApiServiceError('The ZenRows Batch API rejected the request.', {
      upstreamStatus: response.status
    });
  }
  return response.json().catch(() => {
    throw createApiServiceError('ZenRows returned invalid Batch JSON.');
  });
}

export const batchRunEvents = triggerGroup(spec, {
  key: 'batch_run_events',
  name: 'Batch Run Events',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    jobId: {
      async list(ctx) {
        const page: z.infer<typeof optionPageToken> = parseWithServiceError(
          optionPageToken.nullish(),
          ctx.input.pageToken,
          'Invalid ZenRows job selection page token.'
        ) ?? { type: 'regular' };
        const result = parseWithServiceError(
          jobsPage,
          await readBatchPage(ctx.auth.token, page),
          'ZenRows returned an invalid Batch job list.'
        );
        if (result.next_cursor && result.next_cursor === page.cursor) {
          throw createApiServiceError('ZenRows repeated a Batch job cursor.');
        }
        const query = ctx.input.query?.trim().toUpperCase();
        return {
          options: result.jobs
            .filter(job => !query || job.job_id.includes(query))
            .map(job => ({ value: job.job_id, label: `${job.job_id} (${job.type})` })),
          nextPageToken: result.next_cursor
            ? { type: page.type, cursor: result.next_cursor }
            : page.type === 'regular'
              ? { type: 'scheduled' }
              : null
        };
      }
    }
  })
  .routingMatchers(async ctx => [
    { credentialScope: createHash('sha256').update(ctx.auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { jobId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an existing ZenRows Batch job.'
      );
      const state = parseWithServiceError(
        checkpoint.nullish(),
        ctx.input.state,
        'The saved ZenRows Batch run checkpoint is invalid.'
      );
      if (state && state.jobId !== jobId) {
        throw createApiServiceError(
          'The ZenRows checkpoint belongs to a different Batch job.'
        );
      }
      const now = Date.now();
      const pending = new Map(state?.pending.map(item => [item.id, item.lastSeenAt]));
      const readIds = new Set<string>();
      const cursors = new Set<string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let highestSequence = state?.highestSequence ?? 0;
      let cursor: string | undefined;

      for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
        const page = parseWithServiceError(
          runsPage,
          await readBatchPage(ctx.auth.token, { jobId, cursor }),
          'ZenRows returned an invalid Batch run list.'
        );
        for (const run of page.runs) {
          if (run.job_id !== jobId) {
            throw createApiServiceError('ZenRows returned a run for a different Batch job.');
          }
          if (readIds.has(run.run_id)) continue;
          readIds.add(run.run_id);
          highestSequence = Math.max(highestSequence, run.run_sequence);
          const status = terminal.safeParse(run.status);
          const unreported =
            !state || run.run_sequence > state.highestSequence || pending.has(run.run_id);
          if (!status.success) {
            if (unreported && run.status !== 'stopped' && run.status !== 'deleted') {
              pending.set(run.run_id, now);
            } else if (run.status === 'stopped' || run.status === 'deleted') {
              pending.delete(run.run_id);
            }
            continue;
          }
          pending.delete(run.run_id);
          if (state && unreported) {
            events.push({
              idempotencyKey: run.run_id,
              payload: {
                jobId,
                runId: run.run_id,
                runSequence: run.run_sequence,
                status: status.data,
                stats: run.stats,
                updatedAt: run.updated_at
              }
            });
          }
        }
        if (!page.next_cursor) break;
        assertNewPageToken(cursors, page.next_cursor, () =>
          createApiServiceError('ZenRows repeated a Batch run cursor.')
        );
        cursor = page.next_cursor;
      }

      const retained = [...pending]
        .filter(([, lastSeenAt]) => lastSeenAt >= now - retainMs)
        .map(([id, lastSeenAt]) => ({ id, lastSeenAt }));
      if (retained.length > maxPending) {
        throw createApiServiceError('ZenRows pending runs reached the saved limit.');
      }
      return { events, updatedState: { jobId, highestSequence, pending: retained } };
    }
  })
  .build();

export const batchRunFinished = SlateTrigger.create(spec, {
  key: 'batch_run_finished',
  name: 'Batch Run Finished',
  description: 'A run of the selected ZenRows Batch job completed or failed.'
})
  .triggerGroup(batchRunEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['jobId', 'runId', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({ type: `run.${input.status}`, id: input.runId, output: input }))
  .build();
