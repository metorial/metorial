import {
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { DataRobotClient } from '../lib/client';
import { spec } from '../spec';

const window = 7 * 24 * 3_600_000;
const pageSize = 100;
const maxPages = 20;
const finished = ['COMPLETED', 'ABORTED', 'FAILED'];
const count = z.number().nullish();
const outputSchema = z.object({
  jobId: z.string(),
  status: z.string(),
  statusDetails: z.string().nullable(),
  createdAt: z.string(),
  deploymentId: z.string().nullable(),
  scoredRows: z.number().nullable(),
  failedRows: z.number().nullable(),
  skippedRows: z.number().nullable(),
  elapsedSeconds: z.number().nullable()
});
const pageSchema = z.object({
  next: z.string().nullish(),
  data: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      statusDetails: z.string().nullish(),
      created: z.string(),
      jobSpec: z.object({ deploymentId: z.string().nullish() }).nullish(),
      scoredRows: count,
      failedRows: count,
      skippedRows: count,
      elapsedTimeSec: count
    })
  )
});
const stateSchema = z.object({ seen: z.array(z.tuple([z.string(), z.number()])) });

export const batchPredictionEvents = triggerGroup(spec, {
  key: 'batch_prediction_events',
  name: 'Batch Prediction Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved DataRobot job checkpoint is invalid.'
            );
      const from = Date.now() - window;
      // The API root is the instance's own hostname; connections saved before the
      // URL moved into auth keep it in config, as the tools do.
      // https://docs.datarobot.com/en/api/get-started/api-quickstart
      const client = new DataRobotClient({
        token: ctx.auth.token,
        endpointUrl: ctx.auth.endpointUrl ?? ctx.config.endpointUrl
      });
      const seen = new Map(state?.seen);
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (let page = 0; ; page++) {
        const response = parseWithServiceError(
          pageSchema,
          await client.listBatchPredictionJobs({
            offset: page * pageSize,
            limit: pageSize,
            startDateTime: new Date(from).toISOString()
          }),
          'DataRobot returned an invalid batch job list.'
        );
        for (const job of response.data) {
          const created = Date.parse(job.created);
          if (!finished.includes(job.status) || seen.has(job.id) || !(created >= from))
            continue;
          seen.set(job.id, created);
          if (!state) continue;
          events.push({
            idempotencyKey: job.id,
            payload: {
              jobId: job.id,
              status: job.status,
              statusDetails: job.statusDetails ?? null,
              createdAt: job.created,
              deploymentId: job.jobSpec?.deploymentId ?? null,
              scoredRows: job.scoredRows ?? null,
              failedRows: job.failedRows ?? null,
              skippedRows: job.skippedRows ?? null,
              elapsedSeconds: job.elapsedTimeSec ?? null
            }
          });
        }
        if (!response.next) break;
        if (page + 1 === maxPages) {
          ctx.warn({
            message: 'Only the newest DataRobot batch prediction jobs were checked.',
            reason: 'datarobot_batch_job_limit'
          });
          break;
        }
      }
      return {
        events,
        updatedState: { seen: [...seen].filter(([, created]) => created >= from) }
      };
    }
  })
  .build();

export const batchPredictionFinished = SlateTrigger.create(spec, {
  key: 'batch_prediction_finished',
  name: 'Batch Prediction Finished',
  description: 'Occurs when a batch prediction job completes, fails, or is aborted.'
})
  .triggerGroup(batchPredictionEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['jobId', 'status'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `batch_prediction.${input.status.toLowerCase()}`,
    id: input.jobId,
    output: input
  }))
  .build();
