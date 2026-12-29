import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { accountScope, clientFor } from './storage-events-trigger-group';

const RETAIN_ABSENT_MS = 48 * 60 * 60 * 1000;
const taskId = z
  .string()
  .regex(/^aryn:t-[a-zA-Z0-9_-]+$/)
  .max(128);
const terminal = z.enum(['done', 'abort', 'cancel']);
// The REST reference lists done/abort/cancel/run/queue, while the official Python
// SDK models queued/running/done/cancelled without regard to case. Only terminal
// states emit, so any other status must not fail the whole poll.
// https://docs.aryn.ai/api-reference/partition/list-async-tasks
// https://pypi.org/project/aryn-sdk/0.2.15/ (aryn_sdk/types/task.py)
const taskStatus = z.string().transform(value => {
  let status = value.toLowerCase();
  return status === 'cancelled' ? 'cancel' : status;
});
const taskList = z.object({
  tasks: z.record(taskId, z.object({ action: z.string(), task_status: taskStatus }))
});
const eventSchema = z.object({
  taskType: z.enum(['partition', 'add_document']),
  taskId,
  status: terminal,
  docsetId: z.string().optional(),
  observedAt: z.iso.datetime()
});
const stateSchema = z.object({ scope: z.string(), seen: z.array(seenEntrySchema) });
type Event = z.infer<typeof eventSchema>;
type TaskType = Event['taskType'];
const addDocumentTemplate = '/v1/storage/docsets/{docset_id}/docs';
const addDocumentPath = /^\/v1\/storage\/docsets\/([a-zA-Z0-9_:-]{1,256})\/docs$/;
const eventId = (row: Event) => `${row.taskType}:${row.taskId}:${row.status}`;

const taskFeed = (taskType: TaskType, name: string) => {
  let schema = eventSchema.extend({ taskType: z.literal(taskType) });
  let group = triggerGroup(spec, {
    key: `${taskType}_task_events`,
    name: `${name} Events`,
    description: 'Watch terminal task statuses visible to the connected Aryn API key.',
    eventSchema: schema
  })
    .routingMatchers(async ctx => [{ accountKey: accountScope(ctx) }])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        let scope = JSON.stringify([accountScope(ctx), taskType]);
        let saved =
          ctx.input.state == null
            ? null
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'Invalid Aryn async task checkpoint.'
              );
        let state = saved?.scope === scope ? saved : null;
        let snapshot = parseWithServiceError(
          taskList,
          await clientFor(ctx).listAsyncTasks(taskType),
          'Aryn returned an invalid asynchronous task list.'
        );
        let now = Date.now();
        let observedAt = new Date(now).toISOString();
        let seen = new Map(state?.seen.map(entry => [entry.key, entry.at]));
        let visible = new Set<string>();
        let events: { payload: Event; idempotencyKey: string }[] = [];

        for (let [taskId, task] of Object.entries(snapshot.tasks)) {
          let docsetId =
            taskType === 'add_document' ? addDocumentPath.exec(task.action)?.[1] : undefined;
          if (
            (taskType === 'partition' && task.action !== '/v1/document/partition') ||
            (taskType === 'add_document' && !docsetId && task.action !== addDocumentTemplate)
          )
            throw createApiServiceError('Aryn returned a task outside the requested action.');
          let status = terminal.safeParse(task.task_status);
          if (!status.success) continue;
          let payload = { taskType, taskId, status: status.data, docsetId, observedAt };
          let key = eventId(payload);
          visible.add(key);
          if (state && !seen.has(key)) events.push({ payload, idempotencyKey: key });
          seen.set(key, now);
        }

        return {
          events,
          updatedState: {
            scope,
            seen: [...seen]
              .filter(([key, at]) => visible.has(key) || at >= now - RETAIN_ABSENT_MS)
              .map(([key, at]) => ({ key, at }))
          }
        };
      }
    })
    .build();

  let trigger = SlateTrigger.create(spec, {
    key: `${taskType}_task_finished`,
    name: `${name} Finished`,
    description: 'Triggers for a newly visible done, aborted, or cancelled Aryn task.'
  })
    .triggerGroup(group)
    .input(schema)
    .output(schema)
    .eventAttributes(['taskId', 'status', 'docsetId'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ctx => ({
      type: `${taskType}.task.${ctx.input.status}`,
      id: eventId(ctx.input),
      output: ctx.input
    }))
    .build();
  return { group, trigger };
};

export let partitionTaskFeed = taskFeed('partition', 'Partition Task');
export let addDocumentTaskFeed = taskFeed('add_document', 'Add Document Task');
