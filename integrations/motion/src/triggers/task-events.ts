import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  pruneSeenEntries,
  rememberPageToken,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MotionClient } from '../lib/client';
import { spec } from '../spec';

let id = z.string().min(1);
let dateTime = z
  .string()
  .datetime({ offset: true })
  .refine(value => Number.isFinite(Date.parse(value)));
let taskSchema = z.object({
  id,
  name: z.string(),
  workspace: z.object({ id }),
  project: z.object({ id }).nullish(),
  // The list-tasks reference does not mark status.name as required.
  status: z.object({ name: z.string().nullish() }).nullish(),
  createdTime: dateTime,
  completed: z.boolean(),
  completedTime: dateTime.nullish()
});
let cursorSchema = z.string().refine(value => value.trim().length > 0);
let pageSchema = z.object({
  tasks: z.array(taskSchema),
  meta: z.object({ nextCursor: z.string().nullish() })
});
let eventSchema = z.object({
  type: z.enum(['task.created', 'task.completed']),
  id,
  taskId: id,
  name: z.string(),
  workspaceId: id,
  projectId: id.optional(),
  status: z.string().optional(),
  occurredAt: dateTime
});
let outputSchema = eventSchema.omit({ id: true, type: true });

let pagesPerPoll = 8;
let maxCursors = 2_000;
let maxSeen = 12_000;
let overlapMs = 60 * 60 * 1000;
let clock = z.number().int().nonnegative();
let stateSchema = z
  .object({
    startedAt: clock,
    checkedAt: clock,
    seen: z.array(seenEntrySchema).max(maxSeen),
    scan: z
      .object({
        through: clock,
        // A bad saved cursor is recoverable independently of the checkpoint.
        cursors: z.array(z.unknown()).max(maxCursors)
      })
      .optional()
  })
  .refine(
    value =>
      value.startedAt <= value.checkedAt &&
      (!value.scan || value.scan.through >= value.checkedAt)
  );

let fail = (message: string) =>
  createApiServiceError(message, { reason: 'motion_task_poll_failed' });

let isRejectedCursor = (error: unknown) => {
  let status = getUpstreamErrorStatus(error);
  return (
    error instanceof Error &&
    status !== undefined &&
    [400, 404, 410, 422].includes(status) &&
    /\b(?:(?:invalid|expired|malformed|unknown) (?:pagination )?cursor|(?:pagination )?cursor (?:is |has )?(?:invalid|expired|malformed|not found))\b/i.test(
      error.message
    )
  );
};

export let taskEvents = triggerGroup(spec, {
  key: 'task_events',
  name: 'Task Events',
  description: 'Detect newly created or completed Motion tasks.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      if (ctx.input.state === null) {
        return { events: [], updatedState: { startedAt: now, checkedAt: now, seen: [] } };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Motion task checkpoint.'
      );
      if (!state.scan && now <= state.checkedAt) return { events: [] };
      let through = state.scan?.through ?? now;
      let from = Math.max(state.startedAt, state.checkedAt - overlapMs);
      let savedCursors = z.array(cursorSchema).safeParse(state.scan?.cursors ?? []);
      let recovered =
        !savedCursors.success || new Set(savedCursors.data).size !== savedCursors.data.length;
      let cursors = new Set(recovered ? [] : savedCursors.data);
      let cursor = recovered ? undefined : savedCursors.data?.at(-1);
      let seen = new Map(state.seen.map(entry => [entry.key, entry]));
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let client = new MotionClient({ token: ctx.auth.token });
      let complete = false;
      let restart = () => {
        ctx.warn('motion_task_cursor_restarted');
        recovered = true;
        cursors.clear();
        cursor = undefined;
      };
      if (recovered) ctx.warn('motion_task_cursor_restarted');

      for (let page = 0; page < pagesPerPoll; page++) {
        let response: unknown;
        try {
          response = await client.listTasks({ includeAllStatuses: true, cursor });
        } catch (error) {
          if (!state.scan || recovered || !cursor || !isRejectedCursor(error)) throw error;
          restart();
          continue;
        }
        let result = parseWithServiceError(
          pageSchema,
          response,
          'Motion returned an invalid task page.'
        );
        let next = result.meta.nextCursor ?? undefined;
        if (
          next !== undefined &&
          (!cursorSchema.safeParse(next).success || !rememberPageToken(cursors, next))
        ) {
          if (!state.scan || recovered)
            throw fail('Motion returned an invalid or repeated task page cursor.');
          restart();
          continue;
        }
        for (let task of result.tasks) {
          let emit = (type: 'task.created' | 'task.completed', value: string) => {
            let at = Date.parse(value);
            if (at <= state.startedAt || at < from || at > through) return;
            let occurredAt = new Date(at).toISOString();
            let idempotencyKey = JSON.stringify([type, task.id, occurredAt]);
            let key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) return;
            seen.set(key, { key, at });
            events.push({
              idempotencyKey,
              payload: {
                type,
                id: idempotencyKey,
                taskId: task.id,
                name: task.name,
                workspaceId: task.workspace.id,
                projectId: task.project?.id,
                status: task.status?.name ?? undefined,
                occurredAt
              }
            });
          };
          emit('task.created', task.createdTime);
          if (task.completed && task.completedTime) emit('task.completed', task.completedTime);
        }
        cursor = next;
        if (!cursor) {
          complete = true;
          break;
        }
        if (cursors.size > maxCursors)
          throw fail('Motion task scan exceeded the cursor limit.');
      }

      let checkedAt = complete ? through : state.checkedAt;
      return {
        events,
        updatedState: {
          startedAt: state.startedAt,
          checkedAt,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: Math.max(state.startedAt, checkedAt - overlapMs),
            maxEntries: maxSeen,
            onOverflow: () => {
              throw fail('Motion task scan exceeded the recent event limit.');
            }
          }),
          ...(!complete ? { scan: { through, cursors: [...cursors] } } : {})
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    let user = parseWithServiceError(
      z.object({ id }),
      await new MotionClient({ token: ctx.auth.token }).getMe(),
      'Motion did not return the connected user ID.'
    );
    return [{ userId: user.id }];
  })
  .build();

export let taskTriggers = (
  [
    ['task.created', 'task_created', 'Task Created'],
    ['task.completed', 'task_completed', 'Task Completed']
  ] as const
).map(([type, key, name]) =>
  SlateTrigger.create(spec, { name, key })
    .triggerGroup(taskEvents)
    .input(eventSchema.extend({ type: z.literal(type) }))
    .output(outputSchema)
    .eventAttributes(['taskId', 'workspaceId', 'projectId', 'status'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ctx => {
      let { type, id, ...output } = ctx.input;
      return { type, id, output };
    })
    .build()
);
