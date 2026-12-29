import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const lookback = 120 * minute;
const pendingLimit = 24 * 60 * minute;
const maxPages = 50;

const selectionSchema = z.object({
  robotId: z.string().min(1).describe('Robot ID. Call list_robots to find it.')
});
const stateSchema = z.object({
  robotId: z.string(),
  startedAt: z.number(),
  from: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});
const taskSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  createdAt: z.number(),
  finishedAt: z.number().nullish(),
  runByTaskMonitorId: z.string().nullish(),
  robotBulkRunId: z.string().nullish(),
  inputParameters: z.record(z.string(), z.unknown()).nullish(),
  capturedTexts: z.record(z.string(), z.unknown()).nullish(),
  capturedLists: z.record(z.string(), z.unknown()).nullish(),
  capturedDataTemporaryUrl: z.string().nullish(),
  userFriendlyError: z.string().nullish()
});
const pageSchema = z.object({ items: z.array(z.unknown()), hasMore: z.boolean() });
const eventSchema = z.object({
  taskId: z.string(),
  robotId: z.string(),
  status: z.enum(['successful', 'failed']),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  monitorId: z.string().nullable(),
  bulkRunId: z.string().nullable(),
  inputParameters: z.record(z.string(), z.unknown()),
  capturedTexts: z.record(z.string(), z.unknown()),
  capturedLists: z.record(z.string(), z.unknown()),
  capturedDataTemporaryUrl: z
    .string()
    .nullish()
    .describe('Temporary link to the captured data when it is too large to include'),
  error: z.string().nullable()
});

export const taskEvents = triggerGroup(spec, {
  key: 'task_events',
  name: 'Task Events',
  description: 'Watch for finished tasks of one robot, including monitor and bulk runs.',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ({ auth }) => [{ credential: seenEntryKey(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const chosen = selectionSchema.safeParse(ctx.input.selection);
      if (!chosen.success) throw createApiServiceError('Select a Browse AI robot to watch.');
      const { robotId } = chosen.data;
      const now = Date.now();
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { robotId, startedAt: now, from: now - lookback, seen: [] }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Browse AI checkpoint is invalid.'
      );
      if (state.robotId !== robotId)
        throw createApiServiceError('The saved checkpoint belongs to another robot.');

      const client = new Client(ctx.auth);
      const seen = new Map(state.seen);
      const events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      let oldestPending = Number.POSITIVE_INFINITY;
      let lastCreated = state.from;
      let complete = false;
      for (let page = 1; page <= maxPages && !complete; page++) {
        const result = parseWithServiceError(
          pageSchema,
          await client.listTasks(robotId, {
            sort: 'createdAt',
            fromDate: state.from,
            page,
            pageSize: 10
          }),
          'Browse AI returned an invalid task page.'
        );
        complete = !result.hasMore;
        for (const raw of result.items) {
          const parsed = taskSchema.safeParse(raw);
          if (!parsed.success) continue;
          const task = parsed.data;
          lastCreated = Math.max(lastCreated, task.createdAt);
          if (task.status !== 'successful' && task.status !== 'failed') {
            if (task.createdAt >= now - pendingLimit)
              oldestPending = Math.min(oldestPending, task.createdAt);
            continue;
          }
          if (seen.has(task.id)) continue;
          seen.set(task.id, task.createdAt);
          if ((task.finishedAt ?? task.createdAt) < state.startedAt) continue;
          events.push({
            idempotencyKey: task.id,
            payload: {
              taskId: task.id,
              robotId,
              status: task.status,
              createdAt: new Date(task.createdAt).toISOString(),
              finishedAt: task.finishedAt ? new Date(task.finishedAt).toISOString() : null,
              monitorId: task.runByTaskMonitorId ?? null,
              bulkRunId: task.robotBulkRunId ?? null,
              inputParameters: task.inputParameters ?? {},
              capturedTexts: task.capturedTexts ?? {},
              capturedLists: task.capturedLists ?? {},
              capturedDataTemporaryUrl: task.capturedDataTemporaryUrl ?? null,
              error: task.userFriendlyError ?? null
            }
          });
        }
      }
      const reached = complete ? Math.max(state.from, now - lookback) : lastCreated;
      const from = Math.min(reached, oldestPending);
      return {
        events,
        updatedState: {
          robotId,
          startedAt: state.startedAt,
          from,
          seen: [...seen].filter(([, createdAt]) => createdAt >= from)
        }
      };
    }
  })
  .build();

export const taskFinished = SlateTrigger.create(spec, {
  key: 'task_finished',
  name: 'Task Finished'
})
  .triggerGroup(taskEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['robotId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'task.finished', id: input.taskId, output: input }))
  .build();
