import { createApiServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { CohereClient } from '../lib/client';
import { cohereApiError } from '../lib/errors';
import { spec } from '../spec';

const eventSchema = z.object({
  jobId: z.string(),
  status: z.enum(['complete', 'cancelled', 'failed']),
  name: z.string().optional(),
  createdAt: z.string().optional(),
  model: z.string().optional(),
  inputDatasetId: z.string().optional(),
  outputDatasetId: z.string().optional()
});
const text = z.string().nullish().catch(undefined);
const row = z.looseObject({
  job_id: z.string().min(1),
  status: z.string(),
  name: text,
  created_at: text,
  model: text,
  input_dataset_id: text,
  output_dataset_id: text
});
const stateSchema = z.object({ scope: z.string(), finished: z.array(z.string()) });

export const accountEmbedJobs = triggerGroup(spec, {
  key: 'all_embed_jobs',
  name: 'All Embedding Jobs',
  description: 'Watch every embedding job in the account for its final outcome.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ credential: seenEntryKey(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const scope = seenEntryKey(ctx.auth.token);
      const saved = stateSchema.safeParse(ctx.input.state);
      const state = saved.success && saved.data.scope === scope ? saved.data : null;
      const response = await new CohereClient(ctx.auth).listEmbedJobs().catch(error => {
        throw cohereApiError(error, 'list embedding jobs');
      });
      const list = z
        .object({ embed_jobs: z.array(z.unknown()).nullish() })
        .safeParse(response);
      if (!list.success)
        throw createApiServiceError('Cohere returned an invalid embedding job list.');

      const previous = new Set(state?.finished);
      const finished: string[] = [];
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const value of list.data.embed_jobs ?? []) {
        const job = row.safeParse(value);
        const status = eventSchema.shape.status.safeParse(job.data?.status);
        if (!job.success || !status.success) continue;
        const key = seenEntryKey(job.data.job_id);
        finished.push(key);
        if (!state || previous.has(key)) continue;
        events.push({
          idempotencyKey: `cohere:embed_job:${job.data.job_id}:finished`,
          payload: {
            jobId: job.data.job_id,
            status: status.data,
            name: job.data.name ?? undefined,
            createdAt: job.data.created_at ?? undefined,
            model: job.data.model ?? undefined,
            inputDatasetId: job.data.input_dataset_id ?? undefined,
            outputDatasetId: job.data.output_dataset_id || undefined
          }
        });
      }
      return { events, updatedState: { scope, finished } };
    }
  })
  .build();

export const anyEmbedJobFinished = SlateTrigger.create(spec, {
  key: 'any_embed_job_finished',
  name: 'Any Embedding Job Finished',
  description: 'Any embedding job in the account completed, failed, or was cancelled.'
})
  .triggerGroup(accountEmbedJobs)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['jobId', 'status', 'model'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'embed_job.finished',
    id: `cohere:embed_job:${input.jobId}:finished`,
    output: input
  }))
  .build();
