import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const resourceId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const selectionSchema = z.object({
  teamId: resourceId.optional().describe('Team ID from list_teams for organization tokens.'),
  projectId: resourceId.describe('Project ID from list_projects.'),
  jobId: resourceId.describe('Job ID from list_resources.')
});
const pageSize = 100;
const pageBudget = 10;
const cursorHistoryLimit = 32;
const settlementMs = 60_000;
const sourceSchema = z.string().regex(/^[a-f0-9]{64}$/);
const jobUidSchema = z.string().length(24);
const cursorSchema = z.string().length(24);
const checkpointTime = z.int().nonnegative();
const checkpointSchema = z
  .object({
    source: sourceSchema,
    jobUid: jobUidSchema,
    from: checkpointTime,
    window: z
      .object({
        until: checkpointTime,
        cursors: z.array(cursorSchema).max(cursorHistoryLimit)
      })
      .optional()
  })
  .refine(({ from, window }) => !window || window.until > from);
const legacyCheckpointSchema = z.object({
  source: sourceSchema,
  concluded: z.array(resourceId).max(pageSize * pageBudget)
});
const jobSchema = z.object({
  data: z.object({ id: resourceId, projectId: resourceId, uid: jobUidSchema })
});
const terminalStatus = z.enum(['SUCCESS', 'FAILED']);
const completionTime = z.iso.datetime({ offset: true });
const runListSchema = z.object({
  data: z.object({
    runs: z
      .array(
        z.object({
          id: resourceId,
          status: z.string(),
          concluded: z.boolean(),
          concludedAt: z.unknown().optional()
        })
      )
      .max(pageSize)
  }),
  pagination: z.object({ hasNextPage: z.boolean(), cursor: z.string().nullish() })
});
const eventSchema = selectionSchema.extend({
  runId: resourceId,
  status: terminalStatus
});
const eventId = (id: string) => `job_run.concluded:${id}`;
const connectionId = (token: string) =>
  createHash('sha256').update('northflank-job-runs:').update(token).digest('hex');

async function readNorthflank(url: string | URL, token: string) {
  const failure = (upstreamStatus?: number) =>
    createApiServiceError('Unable to read Northflank job or run status.', {
      reason: 'northflank_job_poll_failed',
      upstreamStatus
    });
  // Get Job can return deployment settings. Do not send its body through tool diagnostics.
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(4_000)
    });
  } catch {
    throw failure();
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw failure(response.status);
  }
  return response.json().catch(() => {
    throw failure(response.status);
  });
}

async function readJobUid(url: string, token: string, projectId: string, jobId: string) {
  const { data } = parseWithServiceError(
    jobSchema,
    await readNorthflank(url, token),
    'Northflank returned an invalid job identity.'
  );
  if (data.id !== jobId || data.projectId !== projectId)
    throw createApiServiceError('Northflank returned a different project or job.');
  return data.uid;
}

const changedJob = () =>
  createApiServiceError(
    'The Northflank job was replaced. Create a new trigger to watch the replacement.',
    { reason: 'northflank_job_replaced' }
  );

export const jobRuns = triggerGroup(spec, {
  key: 'job_runs',
  name: 'Job Runs',
  description: 'Checks a selected Northflank job for successful and failed runs.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ connection: connectionId(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      const { teamId, projectId, jobId } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select a Northflank project and job.'
      );
      const team =
        teamId ??
        (typeof config.teamId === 'string'
          ? parseWithServiceError(
              resourceId,
              config.teamId,
              'Invalid saved Northflank team ID.'
            )
          : undefined);
      const source = createHash('sha256')
        .update(JSON.stringify([connectionId(auth.token), team, projectId, jobId]))
        .digest('hex');
      const teamPath = team ? `/teams/${encodeURIComponent(team)}` : '';
      const projectPath = `/projects/${encodeURIComponent(projectId)}`;
      const jobUrl = `https://api.northflank.com/v1${teamPath}${projectPath}/jobs/${encodeURIComponent(jobId)}`;
      const prior =
        input.state == null
          ? null
          : parseWithServiceError(
              z.union([checkpointSchema, legacyCheckpointSchema]),
              input.state,
              'Invalid Northflank job checkpoint.'
            );
      const now = Date.now();
      const jobUid = await readJobUid(jobUrl, auth.token, projectId, jobId);
      // Older checkpoints only identified the slug. Without a trusted UID, rebaseline.
      if (!prior || prior.source !== source || !('jobUid' in prior))
        return { events: [], updatedState: { source, jobUid, from: now } };
      if (prior.jobUid !== jobUid) throw changedJob();

      const { from } = prior;
      const until = prior.window?.until ?? now - settlementMs;
      if (until <= from) return { events: [] };
      const cursors = new Set(prior.window?.cursors);
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      let cursor = prior.window?.cursors.at(-1);
      let complete = false;
      for (let page = 0; page < pageBudget; page++) {
        const url = new URL(`${jobUrl}/runs`);
        url.searchParams.set('per_page', String(pageSize));
        if (cursor) url.searchParams.set('cursor', cursor);
        else url.searchParams.set('page', '1');
        let response: unknown;
        try {
          response = await readNorthflank(url, auth.token);
        } catch (error) {
          if (page === 0 && cursor && getUpstreamErrorStatus(error) === 400) {
            // Restart the same window if the saved cursor has become invalid.
            ctx.warn('northflank_job_run_cursor_reset');
            return {
              events: [],
              updatedState: { source, jobUid, from, window: { until, cursors: [] } }
            };
          }
          throw error;
        }
        const result = parseWithServiceError(
          runListSchema,
          response,
          'Northflank returned an invalid job run history.'
        );
        for (const run of result.data.runs) {
          const status = terminalStatus.safeParse(run.status);
          if (!run.concluded || !status.success) continue;
          const completion = completionTime.safeParse(run.concludedAt);
          if (!completion.success) {
            // Skip the row: failing here would block every later run.
            ctx.warn('northflank_job_run_completion_time_missing');
            continue;
          }
          const concludedAt = Date.parse(completion.data);
          // Use completion time, not run order or start time: an old run can finish now.
          if (concludedAt < from || concludedAt >= until) continue;
          events.set(run.id, {
            payload: {
              ...(team ? { teamId: team } : {}),
              projectId,
              jobId,
              runId: run.id,
              status: status.data
            },
            idempotencyKey: eventId(run.id)
          });
        }
        if (!result.pagination.hasNextPage) {
          complete = true;
          break;
        }
        const next = result.pagination.cursor;
        if (next?.length !== 24)
          throw createApiServiceError(
            'Northflank returned an invalid next job run page cursor.'
          );
        assertNewPageToken(cursors, next, () =>
          createApiServiceError('Northflank repeated a job run page cursor.')
        );
        if (cursors.size > cursorHistoryLimit) {
          const oldest = cursors.values().next().value;
          if (oldest !== undefined) cursors.delete(oldest);
        }
        cursor = next;
      }
      // Fence the chunk against a replacement between reading the UID and paging runs.
      if ((await readJobUid(jobUrl, auth.token, projectId, jobId)) !== jobUid)
        throw changedJob();
      return {
        events: [...events.values()],
        updatedState: complete
          ? { source, jobUid, from: until }
          : { source, jobUid, from, window: { until, cursors: [...cursors] } }
      };
    }
  })
  .build();

const terminalEvents = [
  {
    key: 'job_run_succeeded',
    name: 'Job Run Succeeded',
    type: 'job_run.succeeded',
    status: 'SUCCESS'
  },
  { key: 'job_run_failed', name: 'Job Run Failed', type: 'job_run.failed', status: 'FAILED' }
] as const;

export const jobRunTriggers = terminalEvents.map(({ key, name, type, status }) => {
  const schema = eventSchema.extend({ status: z.literal(status) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(jobRuns)
    .input(schema)
    .output(schema)
    .eventAttributes(['teamId', 'projectId', 'jobId', 'runId', 'status'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ({ input }) => ({ type, id: eventId(input.runId), output: input }))
    .build();
});
