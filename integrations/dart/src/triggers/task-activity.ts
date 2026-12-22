import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const kinds = ['task.created', 'task.completed'] as const;
const clocks = ['created_at', 'completed_at'] as const;
const timestamp = z.iso.datetime({ offset: true });
const id = z.string().regex(/^[A-Za-z0-9]{12}$/);
const userId = z.string().min(1);
const checkpoint = z.object({
  userId,
  through: z.iso.datetime(),
  pendingUntil: z.iso.datetime().optional()
});
const task = z.object({
  id,
  title: z.string(),
  dartboard: z.string(),
  status: z.string(),
  htmlUrl: z.string(),
  parentId: id.nullable(),
  createdAt: timestamp,
  completedAt: timestamp.nullable()
});
const page = z.object({
  count: z.number().int().nonnegative(),
  next: z.string().min(1).nullish(),
  results: z.array(task)
});
const eventSchema = z.object({
  kind: z.enum(kinds),
  taskId: id,
  name: z.string(),
  dartboard: z.string(),
  status: z.string(),
  url: z.string(),
  parentId: id.nullable(),
  occurredAt: timestamp
});
const failure = (message: string) =>
  createApiServiceError(message, { reason: 'dart_task_activity' });
const keyOf = (event: z.infer<typeof eventSchema>) =>
  `${event.kind}:${event.taskId}:${event.occurredAt}`;

async function getIdentity(client: Client) {
  const user = await client.getCurrentUser();
  const parsed = userId.safeParse(user.userId);
  if (!user.isLoggedIn || !parsed.success)
    throw failure('Dart did not identify the connected user.');
  return { userId: parsed.data };
}

const iso = (time: number) => new Date(time).toISOString();

export const taskActivity = triggerGroup(spec, {
  key: 'task_activity',
  name: 'Task Activity',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const identity = await getIdentity(client);
      const now = Date.now();
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { ...identity, through: new Date(now).toISOString() }
        };
      const saved = checkpoint.safeParse(ctx.input.state);
      if (
        !saved.success ||
        saved.data.userId !== identity.userId ||
        Date.parse(saved.data.through) > now
      )
        throw failure('The task checkpoint does not match the connected Dart user.');
      const start = Date.parse(saved.data.through);
      let from = start;
      const horizon = Math.min(now - 60_000, from + 3_600_000);
      let to = saved.data.pendingUntil ? Date.parse(saved.data.pendingUntil) : horizon;
      if (saved.data.pendingUntil && (to <= from || to > horizon))
        throw failure('The pending Dart task window is invalid.');
      if (horizon <= from) return { events: [] };
      const events = new Map<string, z.infer<typeof eventSchema>>();
      let requestsLeft = 24;
      while (requestsLeft >= clocks.length && from < horizon) {
        const batch = new Map<string, z.infer<typeof eventSchema>>();
        let overflow = false;
        // Dart task membership can change between requests (e.g. a task is reopened).
        // Commit a contiguous interval only after both clocks fit on first pages.
        for (const [clock, kind] of [
          [clocks[0], kinds[0]],
          [clocks[1], kinds[1]]
        ] as const) {
          requestsLeft--;
          const result = page.safeParse(
            await client.listTaskActivity({
              clock,
              from: iso(from),
              to: iso(to)
            })
          );
          if (!result.success) throw failure('Dart returned an invalid task activity page.');
          let previousTime = Number.NEGATIVE_INFINITY;
          for (const task of result.data.results) {
            const occurredAt = clock === 'created_at' ? task.createdAt : task.completedAt;
            if (occurredAt === null) continue;
            const time = Date.parse(occurredAt);
            if (time < previousTime)
              throw failure('Dart returned task activity out of timestamp order.');
            previousTime = time;
            if (time < from || time >= to) continue;
            const payload = {
              kind,
              taskId: task.id,
              name: task.title,
              dartboard: task.dartboard,
              status: task.status,
              url: task.htmlUrl,
              parentId: task.parentId,
              occurredAt: iso(time)
            };
            batch.set(keyOf(payload), payload);
          }
          // Dart's upper API bound is inclusive. Once the ordered page reaches
          // that boundary, subsequent rows belong to the next half-open interval.
          if (
            (result.data.next || result.data.count > result.data.results.length) &&
            previousTime < to
          ) {
            overflow = true;
            break;
          }
        }
        const width = to - from;
        if (overflow) {
          if (width <= 1) {
            if (from === start)
              throw failure(
                'Too many Dart tasks share the same millisecond to observe safely.'
              );
            break;
          }
          to = from + Math.floor(width / 2);
          continue;
        }
        for (const [key, event] of batch) events.set(key, event);
        from = to;
        to = Math.min(horizon, from + width * 2);
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ payload, idempotencyKey })),
        updatedState: {
          ...identity,
          through: iso(from),
          ...(from < horizon ? { pendingUntil: iso(to) } : {})
        }
      };
    }
  })
  .routingMatchers(async ctx => [await getIdentity(new Client(ctx.auth))])
  .build();

function taskTrigger(kind: (typeof kinds)[number], key: string, name: string) {
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(taskActivity)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['taskId', 'parentId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.kind === kind;
    })
    .map(async ({ input }) => ({ id: keyOf(input), type: input.kind, output: input }))
    .build();
}

export const taskCreated = taskTrigger(kinds[0], 'task_created', 'Task Created');
export const taskCompleted = taskTrigger(
  kinds[1],
  'task_completed',
  'Task Completion Observed'
);
