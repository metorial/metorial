import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { createFabricClient } from '../tools/common';

const finished = ['Completed', 'Failed', 'Cancelled'];
const rowSchema = z.object({
  id: z.string(),
  itemId: z.string(),
  jobType: z.string().nullish(),
  invokeType: z.string().nullish(),
  status: z.string(),
  startTimeUtc: z.string().nullish(),
  endTimeUtc: z.string().nullish(),
  failureReason: z
    .object({ errorCode: z.string().nullish(), message: z.string().nullish() })
    .nullish()
});
const outputSchema = z.object({
  workspaceId: z.string(),
  itemId: z.string(),
  jobInstanceId: z.string(),
  jobType: z.string().nullable(),
  invokeType: z.string().nullable(),
  status: z.string().describe('Completed, Failed, or Cancelled'),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable()
});
const stateSchema = z.object({ target: z.string(), seen: z.array(z.string()) });

const selectionSchema = z.object({
  workspaceId: z.string().trim().min(1).describe('Workspace ID from List Workspaces.'),
  itemId: z
    .string()
    .trim()
    .min(1)
    .describe('ID of the item to watch, for example a pipeline or notebook, from List Items.')
});

export const itemJobEvents = triggerGroup(spec, {
  key: 'item_job_events',
  name: 'Item Job Events',
  eventSchema: outputSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ tenantId: ctx.auth.tenantId }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { workspaceId, itemId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Fabric workspace and item to watch.'
      );
      const target = `${workspaceId}/${itemId}`;
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Fabric job checkpoint is invalid.'
            );
      const state = saved?.target === target ? saved : null;
      const page = await createFabricClient(ctx).listItemJobs({ workspaceId, itemId });
      if (page.continuationToken)
        throw createApiServiceError('The Fabric job history exceeded the page limit.');
      const rows = parseWithServiceError(
        z.array(rowSchema),
        page.items,
        'Microsoft Fabric returned an invalid job list.'
      ).filter(row => finished.includes(row.status));
      const seen = new Set(state?.seen);
      const fresh = rows
        .filter(row => !seen.has(row.id))
        .sort((a, b) => (a.endTimeUtc ?? '').localeCompare(b.endTimeUtc ?? ''));
      return {
        events: state
          ? fresh.map(row => ({
              idempotencyKey: row.id,
              payload: {
                workspaceId,
                itemId,
                jobInstanceId: row.id,
                jobType: row.jobType ?? null,
                invokeType: row.invokeType ?? null,
                status: row.status,
                startTime: row.startTimeUtc ?? null,
                endTime: row.endTimeUtc ?? null,
                errorCode: row.failureReason?.errorCode ?? null,
                errorMessage: row.failureReason?.message ?? null
              }
            }))
          : [],
        updatedState: {
          target,
          seen: [...fresh.map(row => row.id), ...(state?.seen ?? [])].slice(0, 2000)
        }
      };
    }
  })
  .build();

export const itemJobFinished = SlateTrigger.create(spec, {
  key: 'item_job_finished',
  name: 'Item Job Finished'
})
  .triggerGroup(itemJobEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['status', 'jobType', 'invokeType'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `item_job.${input.status.toLowerCase()}`,
    id: input.jobInstanceId,
    output: input
  }))
  .build();
