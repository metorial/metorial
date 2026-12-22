import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { readParallelEventStream } from '../lib/event-stream';
import { taskGroupIdSchema } from '../lib/schemas';
import { spec } from '../spec';

const terminal = z.enum(['completed', 'failed', 'cancelled']);
const runId = z
  .string()
  .regex(/^trun_[A-Za-z0-9_-]+$/)
  .max(256);
const cursor = z.string().min(1).max(256);
const time = z.iso.datetime({ offset: true });
const groupStatusSchema = z.object({
  type: z.literal('task_group_status'),
  event_id: cursor
});
const selectionSchema = z.object({
  taskGroupId: taskGroupIdSchema.describe(
    'The ID returned when creating the Parallel Task Group.'
  )
});
const checkpoint = z.object({
  taskGroupId: taskGroupIdSchema,
  lastEventId: cursor.nullable()
});
const frameSchema = z.object({
  type: z.literal('task_run.state'),
  event_id: cursor,
  run: z.object({
    run_id: runId,
    taskgroup_id: taskGroupIdSchema.nullish(),
    status: z.enum([
      ...terminal.options,
      'queued',
      'action_required',
      'running',
      'cancelling'
    ]),
    is_active: z.boolean(),
    processor: z.string(),
    modified_at: time.nullish()
  })
});
const eventSchema = z.object({
  taskGroupId: taskGroupIdSchema,
  runId,
  eventId: cursor,
  status: terminal,
  processor: z.string(),
  modifiedAt: time.nullable()
});
const key = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.taskGroupId, event.eventId]);

export const taskGroupEvents = triggerGroup(spec, {
  key: 'task_group_events',
  name: 'Task Group Events',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialScope: createHash('sha256').update(auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const { taskGroupId } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select a Parallel Task Group.'
      );
      const state = parseWithServiceError(
        checkpoint.nullish(),
        input.state,
        'The saved Parallel Task Group checkpoint is invalid.'
      );
      if (state && state.taskGroupId !== taskGroupId) {
        throw createApiServiceError(
          'The saved checkpoint belongs to a different Parallel Task Group.'
        );
      }
      const previous = state?.lastEventId ?? null;
      const deadline = AbortSignal.timeout(10_000);
      const response = await new Client(auth.token).openTaskGroupTriggerStream(
        taskGroupId,
        previous,
        deadline
      );
      const batch = await readParallelEventStream(
        response,
        previous,
        (type, raw) => {
          if (type === 'task_group_status') {
            const status = parseWithServiceError(
              groupStatusSchema,
              raw,
              'Parallel sent an invalid Task Group event.'
            );
            return { cursor: status.event_id };
          }
          const frame = parseWithServiceError(
            frameSchema,
            raw,
            'Parallel sent an invalid Task Group event.'
          );
          if (frame.run.taskgroup_id != null && frame.run.taskgroup_id !== taskGroupId) {
            throw createApiServiceError(
              'Parallel returned a run from a different Task Group.'
            );
          }
          const outcome = terminal.safeParse(frame.run.status);
          if (!outcome.success) return { cursor: frame.event_id };
          if (frame.run.is_active) {
            throw createApiServiceError(
              'Parallel returned an active Task Group run with a terminal status.'
            );
          }
          const payload = {
            taskGroupId,
            runId: frame.run.run_id,
            eventId: frame.event_id,
            status: outcome.data,
            processor: frame.run.processor,
            modifiedAt: frame.run.modified_at ?? null
          };
          return { cursor: frame.event_id, event: { payload, idempotencyKey: key(payload) } };
        },
        'Task Group',
        deadline
      );
      if (batch.reportedError) {
        throw createApiServiceError('Parallel reported a Task Group stream error.');
      }
      return {
        events: batch.events,
        updatedState: { taskGroupId, lastEventId: batch.lastEventId }
      };
    }
  })
  .build();

export const taskGroupRunFinished = SlateTrigger.create(spec, {
  key: 'task_group_run_finished',
  name: 'Task Group Run Finished'
})
  .triggerGroup(taskGroupEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['taskGroupId', 'runId', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: `task_group.run.${input.status}`,
    id: key(input),
    output: input
  }))
  .build();
