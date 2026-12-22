import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const providerId = z.string().min(1).max(256);
const clock = z.number().int().nonnegative().max(8_640_000_000_000_000);
const selection = z.object({
  projectId: providerId.describe('TickTick project ID. Use List Projects to find it.')
});
const checkpoint = selection
  .extend({
    through: clock,
    pending: z.object({ end: clock, sliceEnd: clock }).optional()
  })
  .refine(
    value =>
      !value.pending ||
      (value.through < value.pending.sliceEnd && value.pending.sliceEnd <= value.pending.end)
  );
const completedTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/)
  .refine(value => Number.isFinite(Date.parse(value)));
const task = z.object({
  id: providerId,
  projectId: providerId,
  title: z.string(),
  completedTime,
  status: z.literal(2)
});
const maxPage = 200;
const page = z.array(task).max(maxPage);
const tickTickDate = (ms: number) => new Date(ms).toISOString().replace(/Z$/, '+0000');
const eventId = (row: z.infer<typeof task>) =>
  JSON.stringify([row.projectId, row.id, Date.parse(row.completedTime)]);

export let taskActivity = triggerGroup(spec, {
  key: 'task_activity',
  name: 'Task Activity',
  description: 'Watch completed tasks in one TickTick project.',
  selectionSchema: selection,
  eventSchema: task
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { projectId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Choose a TickTick project to watch.'
      );
      let client = new Client(ctx.auth);
      let now = Date.now();
      if (ctx.input.state === null) {
        let project = await client.getProject(projectId);
        if (project?.id !== projectId)
          throw createApiServiceError('The selected TickTick project is unavailable.');
        return { events: [], updatedState: { projectId, through: now } };
      }
      let state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid TickTick completion checkpoint.'
      );
      if (state.projectId !== projectId)
        throw createApiServiceError('The TickTick checkpoint belongs to a different project.');
      let { through, pending } = state;
      let end = pending?.end ?? now - 60_000;
      if (end <= through) return { events: [] };
      let sliceEnd = pending?.sliceEnd ?? end;
      for (let attempt = 0; attempt < 8; attempt++) {
        // The API's bounds are both inclusive; begin one millisecond after the saved boundary.
        let rows = parseWithServiceError(
          page,
          await client.listCompletedTasks({
            projectIds: [projectId],
            startDate: tickTickDate(through + 1),
            endDate: tickTickDate(sliceEnd)
          }),
          'Invalid TickTick completion page.'
        );
        if (
          rows.some(row => {
            let timestamp = Date.parse(row.completedTime);
            return row.projectId !== projectId || timestamp <= through || timestamp > sliceEnd;
          })
        )
          throw createApiServiceError(
            'TickTick returned a completion outside the selected project or time range.'
          );
        if (rows.length === maxPage) {
          if (sliceEnd - through === 1)
            throw createApiServiceError(
              'TickTick completion results are full at one timestamp; progress was not advanced.'
            );
          sliceEnd = through + Math.floor((sliceEnd - through) / 2);
          continue;
        }
        let unique = [...new Map(rows.map(row => [eventId(row), row])).entries()];
        return {
          events: unique.map(([idempotencyKey, payload]) => ({ payload, idempotencyKey })),
          updatedState: {
            projectId,
            through: sliceEnd,
            ...(sliceEnd < end ? { pending: { end, sliceEnd: end } } : {})
          }
        };
      }
      return { events: [], updatedState: { projectId, through, pending: { end, sliceEnd } } };
    }
  })
  .routingMatchers(async ctx => {
    let projects = parseWithServiceError(
      z.array(z.object({ id: providerId })),
      await new Client(ctx.auth).listProjects(),
      'Invalid TickTick project list.'
    );
    return [...new Set(projects.map(project => project.id))].map(projectId => ({ projectId }));
  })
  .build();

export let taskCompleted = SlateTrigger.create(spec, {
  key: 'task_completed',
  name: 'Task Completed'
})
  .triggerGroup(taskActivity)
  .input(task)
  .output(
    z.object({
      taskId: providerId,
      projectId: providerId,
      title: z.string(),
      completedAt: z.string()
    })
  )
  .eventAttributes(['taskId', 'projectId'])
  .matches(payload => task.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'task.completed',
    id: eventId(input),
    output: {
      taskId: input.id,
      projectId: input.projectId,
      title: input.title,
      completedAt: new Date(input.completedTime).toISOString()
    }
  }))
  .build();
