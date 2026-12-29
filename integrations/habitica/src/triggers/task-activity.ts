import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { HabiticaClient } from '../lib/client';
import { spec } from '../spec';

const userId = z.string().uuid();
const timestamp = z.iso.datetime({ offset: true });
const checkpoint = z.object({ userId, through: z.number().int().nonnegative() });
const sourceTask = z.object({
  // Clients may choose a task ID, and Habitica accepts any UUID-shaped value.
  _id: z.guid(),
  // Assigned group plan tasks have no personal owner.
  userId: userId.optional(),
  text: z.string(),
  type: z.enum(['habit', 'daily', 'todo', 'reward']),
  createdAt: timestamp,
  updatedAt: timestamp,
  completed: z.boolean().optional()
});
const tasks = z.array(sourceTask).max(5_000);
const output = z.object({
  taskId: sourceTask.shape._id,
  userId,
  title: z.string(),
  taskType: sourceTask.shape.type,
  occurredAt: timestamp,
  completed: z.boolean().optional()
});
const eventSchema = output.extend({ kind: z.enum(['task.created', 'task.updated']) });
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.kind}:${event.taskId}:${event.occurredAt}`;

export let taskActivity = triggerGroup(spec, {
  key: 'task_activity',
  name: 'Task Activity',
  description: 'Observe new and recently updated personal tasks returned by Habitica.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let owner = parseWithServiceError(
        userId,
        ctx.auth.userId.trim().toLowerCase(),
        'Reconnect with your Habitica User ID.'
      );
      let now = Date.now();
      if (ctx.input.state === null)
        return { events: [], updatedState: { userId: owner, through: now } };
      let saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Habitica task checkpoint.'
      );
      if (saved.userId !== owner)
        throw createApiServiceError(
          'The Habitica task checkpoint belongs to a different user.'
        );
      let through = now - 60_000;
      if (through <= saved.through) return { events: [] };
      let client = new HabiticaClient({
        ...ctx.auth,
        xClient:
          ctx.auth.xClient ??
          (typeof ctx.config.xClient === 'string' ? ctx.config.xClient : undefined)
      });
      let rows = parseWithServiceError(
        tasks,
        await client.getUserTasks(undefined, undefined, false),
        'Habitica returned an invalid or oversized personal task list.'
      );
      let observed = new Map<string, z.infer<typeof eventSchema>>();
      for (let row of rows) {
        if (row.userId && row.userId.toLowerCase() !== owner)
          throw createApiServiceError('Habitica returned a task owned by a different user.');
        let add = (kind: z.infer<typeof eventSchema>['kind'], at: string) => {
          let ms = Date.parse(at);
          if (ms <= saved.through || ms > through) return;
          let payload = {
            kind,
            taskId: row._id,
            userId: owner,
            title: row.text,
            taskType: row.type,
            occurredAt: new Date(ms).toISOString(),
            completed: row.completed
          };
          observed.set(eventId(payload), payload);
        };
        add('task.created', row.createdAt);
        if (Date.parse(row.updatedAt) > Date.parse(row.createdAt))
          add('task.updated', row.updatedAt);
      }
      return {
        events: [...observed]
          .sort((a, b) => a[1].occurredAt.localeCompare(b[1].occurredAt))
          .map(([idempotencyKey, payload]) => ({ payload, idempotencyKey })),
        updatedState: { userId: owner, through }
      };
    }
  })
  .routingMatchers(async ctx => [{ userId: ctx.auth.userId.trim().toLowerCase() }])
  .build();

export let taskActivityTriggers = (
  [
    ['task.created', 'task_created', 'Task Created'],
    ['task.updated', 'task_updated', 'Task Updated']
  ] as const
).map(([kind, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(taskActivity)
    .input(eventSchema.refine(value => value.kind === kind))
    .output(output)
    .eventAttributes(['taskId', 'taskType', 'userId'])
    .matches(payload => {
      let event = eventSchema.safeParse(payload);
      return event.success && event.data.kind === kind;
    })
    .map(async ({ input: { kind, ...data } }) => ({
      type: kind,
      id: eventId({ kind, ...data }),
      output: data
    }))
    .build()
);
