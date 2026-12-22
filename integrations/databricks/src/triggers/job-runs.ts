import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { DatabricksClient } from '../lib/client';
import { databricksServiceError } from '../lib/errors';
import { spec } from '../spec';

const jobIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const selectionSchema = z.object({
  jobId: jobIdSchema.describe('Databricks job ID from List Jobs.')
});
const time = z.number().int().nonnegative();
const apiId = z.union([z.number().int().positive().transform(String), jobIdSchema]);
const pageSchema = z.object({
  runs: z
    .array(
      z.object({
        job_id: apiId,
        run_id: apiId,
        start_time: time.optional(),
        run_name: z.string().optional(),
        run_page_url: z.string().optional(),
        run_type: z.literal('JOB_RUN').optional()
      })
    )
    .max(25)
    .default([]),
  next_page_token: z.string().min(1).max(4096).optional()
});
const stateSchema = z.object({
  workspace: z.string(),
  jobId: jobIdSchema,
  from: time,
  scan: z.object({ until: time, pageToken: z.string().min(1).max(4096) }).optional()
});
const eventSchema = z.object({
  workspace: z.string(),
  jobId: jobIdSchema,
  runId: jobIdSchema,
  runName: z.string().nullable(),
  runUrl: z.string().nullable(),
  startedAt: z.string()
});
const eventId = (e: z.infer<typeof eventSchema>) => `${e.workspace}:${e.jobId}:${e.runId}`;
const delay = 2 * 60_000;
const workspaceSchema = z
  .url({ protocol: /^https$/ })
  .refine(value => {
    const parsed = new URL(value);
    return (
      parsed.pathname === '/' &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    );
  })
  .transform(value => new URL(value).origin);

// https://docs.databricks.com/api/jobs/v2/list-runs.md
export const databricksJobRuns = triggerGroup(spec, {
  key: 'job_runs',
  name: 'Job Runs',
  description: 'Watch new runs of a saved Databricks job.',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { jobId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Databricks job.'
      );
      const host = workspaceSchema.safeParse(ctx.config.workspaceUrl);
      if (!host.success)
        throw databricksServiceError('Provide the HTTPS origin of your Databricks workspace.');
      const workspace = host.data;
      const client = new DatabricksClient({ workspaceUrl: workspace, token: ctx.auth.token });
      const saved = stateSchema.safeParse(ctx.input.state);
      if (
        ctx.input.state != null &&
        (!saved.success || saved.data.jobId !== jobId || saved.data.workspace !== workspace)
      ) {
        throw databricksServiceError(
          'The Databricks run checkpoint does not match the workspace and job.'
        );
      }
      if (!saved.success) {
        const job = z.object({ job_id: apiId }).safeParse(await client.getJob(jobId));
        if (!job.success || job.data.job_id !== jobId) {
          throw databricksServiceError('Databricks returned a mismatched job.');
        }
        return { events: [], updatedState: { workspace, jobId, from: Date.now() } };
      }

      const { from, scan } = saved.data;
      const until = scan?.until ?? Math.min(Date.now() - delay, from + 86_400_000);
      if (until <= from) return { events: [] };
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      const tokens = new Set<string>();
      let pageToken = scan?.pageToken;
      for (let i = 0; i < 4; i++) {
        if (pageToken) tokens.add(pageToken);
        const raw = await client.listJobRuns({
          jobId,
          runType: 'JOB_RUN',
          startTimeFrom: from,
          startTimeTo: until - 1,
          pageToken,
          limit: 25
        });
        const result = pageSchema.safeParse(raw);
        if (!result.success || result.data.runs.some(run => run.job_id !== jobId)) {
          throw databricksServiceError('Databricks returned invalid or mismatched job runs.');
        }
        for (const row of result.data.runs) {
          if (row.start_time === undefined || row.start_time < from || row.start_time >= until)
            continue;
          const payload = {
            workspace,
            jobId,
            runId: row.run_id,
            runName: row.run_name ?? null,
            runUrl: row.run_page_url ?? null,
            startedAt: new Date(row.start_time).toISOString()
          };
          const idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        const next = result.data.next_page_token;
        if (!next)
          return {
            events: [...events.values()],
            updatedState: { workspace, jobId, from: until }
          };
        if (tokens.has(next))
          throw databricksServiceError('Databricks repeated a job run page token.');
        pageToken = next;
      }
      return {
        events: [...events.values()],
        updatedState: { workspace, jobId, from, scan: { until, pageToken } }
      };
    }
  })
  .routingMatchers(async ctx => {
    const workspace = workspaceSchema.safeParse(ctx.config.workspaceUrl);
    return workspace.success ? [{ workspace: workspace.data }] : [];
  })
  .build();

export const databricksJobRunStarted = SlateTrigger.create(spec, {
  key: 'job_run_started',
  name: 'Job Run Started',
  description: 'Databricks recorded a start time for a run of the selected job.'
})
  .triggerGroup(databricksJobRuns)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['jobId', 'runId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: eventId(input),
    type: 'databricks.job_run.started',
    output: input
  }))
  .build();
