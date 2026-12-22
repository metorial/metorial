import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1).max(256);
const ts = z.iso.datetime({ offset: true });
const ms = z.number().int().nonnegative();
const overlap = 10 * 60_000;
const page = z.object({
  docs: z.array(z.object({ status: z.string() }).passthrough()).max(100),
  has_more: z.boolean().optional(),
  total: ms.optional(),
  next_token: z.string().min(1).max(4096).nullish()
});
const taskRow = z.object({
  task_id: id,
  type: id,
  project: id.nullish(),
  batch: id.nullish(),
  unique_id: id.nullish(),
  completed_at: ts,
  response: z.record(z.string(), z.unknown()).nullish()
});
const taskOutput = z.object({
  taskId: id,
  taskType: id,
  project: id.nullable(),
  batch: id.nullable(),
  uniqueId: id.nullable(),
  completedAt: ts,
  response: z.record(z.string(), z.unknown()).nullable()
});
const taskSelection = z.object({
  project: id.optional().describe('Limit the watch to a project name from List Projects.')
});
const taskState = z
  .object({
    project: id.nullable(),
    activatedAt: ms,
    through: ms,
    seen: z.array(z.tuple([z.string().max(512), ms])).max(1000)
  })
  .refine(value => value.through >= value.activatedAt);
const taskKey = (payload: z.infer<typeof taskOutput>) =>
  `${payload.taskId}:${payload.completedAt}`;
// Scale provides no account-identity read API. Polling stays inside its credential's live or test scope.
const routingMatchers = async () => [{ origin: 'https://api.scale.com' }];

export const taskOutcomes = triggerGroup(spec, {
  key: 'task_outcomes',
  name: 'Scale Task Completions',
  description: 'Watch completed tasks for the connected API key or a selected project.',
  selectionSchema: taskSelection,
  eventSchema: taskOutput
})
  .routingMatchers(routingMatchers)
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const { project } = parseWithServiceError(
        taskSelection,
        input.selection ?? {},
        'Select a valid Scale project.'
      );
      const now = Date.now();
      if (input.state == null)
        return {
          events: [],
          updatedState: { project: project ?? null, activatedAt: now, through: now, seen: [] }
        };
      const saved = parseWithServiceError(
        taskState,
        input.state,
        'The saved Scale task checkpoint is invalid.'
      );
      if (saved.project !== (project ?? null))
        throw createApiServiceError(
          'The selected Scale project has changed. Create a new watch.'
        );
      if (now <= saved.through) return { events: [] };
      const from = Math.max(saved.activatedAt, saved.through - overlap);
      const seen = new Map(saved.seen);
      const events: { payload: z.infer<typeof taskOutput>; idempotencyKey: string }[] = [];
      const tokens = new Set<string>();
      const client = new Client(auth);
      let nextToken: string | undefined;
      let end = now;
      for (let i = 0; i < 10; i++) {
        const data = parseWithServiceError(
          page,
          await client.listTasks(
            {
              project,
              status: 'completed',
              includeAttachmentUrl: false,
              limit: 100,
              nextToken,
              completedAfter: new Date(Math.max(0, from - 1)).toISOString(),
              completedBefore: new Date(end + 1).toISOString()
            },
            { timeout: 5000, maxRedirects: 0 }
          ),
          'Scale returned an invalid tasks page.'
        );
        // A busy window is narrowed so the checkpoint can still advance.
        if (i === 0 && (data.total ?? 0) > 1000 && end - saved.through > 1000) {
          end = saved.through + Math.floor((end - saved.through) / 2);
          i = -1;
          continue;
        }
        for (const raw of data.docs) {
          if (raw.status !== 'completed') continue;
          const item = parseWithServiceError(
            taskRow,
            raw,
            'Scale returned an invalid completed task.'
          );
          if (project && item.project && item.project !== project)
            throw createApiServiceError('Scale returned a task from a different project.');
          const when = Date.parse(item.completed_at);
          if (when < from || when <= saved.activatedAt || when > end) continue;
          const payload = {
            taskId: item.task_id,
            taskType: item.type,
            project: item.project ?? project ?? null,
            batch: item.batch ?? null,
            uniqueId: item.unique_id ?? null,
            completedAt: new Date(when).toISOString(),
            response: item.response ?? null
          };
          const key = taskKey(payload);
          if (seen.has(key)) continue;
          seen.set(key, when);
          events.push({ payload, idempotencyKey: key });
        }
        if (!data.next_token) {
          if (data.has_more)
            throw createApiServiceError('Scale omitted the next tasks page token.');
          return {
            events,
            updatedState: parseWithServiceError(
              taskState,
              {
                ...saved,
                through: end,
                seen: [...seen].filter(([, when]) => when >= end - overlap)
              },
              'The Scale task watch exceeded its checkpoint limit.'
            )
          };
        }
        assertNewPageToken(tokens, data.next_token, () =>
          createApiServiceError('Scale repeated a tasks page token.')
        );
        nextToken = data.next_token;
      }
      throw createApiServiceError('The Scale task watch exceeded its ten-page scan limit.');
    }
  })
  .build();

export const taskCompleted = SlateTrigger.create(spec, {
  key: 'task_completed',
  name: 'Task Completed'
})
  .triggerGroup(taskOutcomes)
  .input(taskOutput)
  .output(taskOutput)
  .eventAttributes(['taskId', 'taskType', 'project', 'batch'])
  .matches(payload => taskOutput.safeParse(payload).success)
  .map(async ({ input }) => ({ id: taskKey(input), type: 'task.completed', output: input }))
  .build();
