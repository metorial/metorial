import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { BugherdClient } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const timestamp = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  projectId: id.describe(
    'BugHerd project ID. Use List Projects to find the project you want to watch.'
  )
});
const pendingSchema = z.object({
  until: z.number().int().nonnegative(),
  nextPage: z.number().int().min(2),
  total: z.number().int().positive(),
  rowsRead: z.number().int().positive(),
  previousIds: z.array(id).min(1).max(100)
});
const stateSchema = selectionSchema.extend({
  from: z.number().int().nonnegative(),
  pending: pendingSchema.optional()
});
const taskSchema = z.object({
  id,
  project_id: id,
  local_task_id: id,
  title: z.string().nullish(),
  status: z.string().nullish(),
  created_at: timestamp,
  updated_at: timestamp
});
const outputSchema = z.object({
  taskId: id,
  projectId: id,
  taskNumber: id,
  title: z.string().nullish(),
  status: z.string().nullish(),
  createdAt: timestamp,
  updatedAt: timestamp
});
const eventSchema = outputSchema.extend({ type: z.enum(['task.created', 'task.updated']) });
type Event = z.infer<typeof eventSchema>;
const eventId = (event: Event) =>
  event.type === 'task.created'
    ? `task:${event.projectId}:${event.taskId}`
    : `task:${event.projectId}:${event.taskId}:${event.updatedAt}`;

export const taskEvents = triggerGroup(spec, {
  key: 'tasks',
  name: 'Project Task Events',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    projectId: {
      list: async ctx => {
        const page =
          ctx.input.pageToken == null
            ? 1
            : parseWithServiceError(id, ctx.input.pageToken, 'Invalid BugHerd project page.');
        const projects = await new BugherdClient(ctx.auth.token).listProjects(page);
        const query = ctx.input.query?.trim().toLowerCase();
        return {
          options: projects
            .filter(
              project =>
                !query ||
                project.name.toLowerCase().includes(query) ||
                String(project.id) === query
            )
            .map(project => ({ value: project.id, label: project.name })),
          // A filtered page can be empty even when there are more projects to search.
          nextPageToken: projects.length ? page + 1 : null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a BugHerd project to watch.'
      );
      const client = new BugherdClient(ctx.auth.token);
      if (ctx.input.state == null) {
        const project = await client.getProject(projectId);
        if (project?.id !== projectId) {
          throw createApiServiceError('BugHerd did not confirm the selected project.');
        }
        return { events: [], updatedState: { projectId, from: Date.now() } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid BugHerd polling state.'
      );
      if (state.projectId !== projectId) {
        throw createApiServiceError(
          'The BugHerd task checkpoint does not match the selected project.'
        );
      }
      if (
        state.pending &&
        (state.pending.until <= state.from ||
          state.pending.until > Date.now() ||
          state.pending.rowsRead > state.pending.total ||
          state.pending.rowsRead < state.pending.previousIds.length)
      ) {
        throw createApiServiceError('Invalid BugHerd task polling window.');
      }
      const until = state.pending?.until ?? Date.now() - 120_000;
      if (until <= state.from) return { events: [] };
      const events = new Map<string, Event>();
      const inWindow = (time: number) => time > state.from && time <= until;
      const readPage = async (page: number) => {
        const { tasks, meta } = await client.listTasks(projectId, {
          updatedSince: new Date(state.from).toISOString(),
          page
        });
        const total = meta?.count;
        if (!Number.isSafeInteger(total) || total < tasks.length || tasks.length > 100) {
          throw createApiServiceError('BugHerd returned invalid task pagination.');
        }
        const rows = tasks.map(row => {
          const task = parseWithServiceError(taskSchema, row, 'Invalid BugHerd task.');
          if (task.project_id !== projectId) {
            throw createApiServiceError('BugHerd returned a task from a different project.');
          }
          return task;
        });
        return { rows, total };
      };
      const restart = () => {
        ctx.warn({
          message:
            'BugHerd task pages changed during polling. Restarting from the last complete window.',
          reason: 'bugherd_task_page_drift'
        });
        return { events: [], updatedState: { projectId, from: state.from } };
      };
      let total = state.pending?.total;
      let rowsRead = state.pending?.rowsRead ?? 0;
      let previousIds = state.pending?.previousIds ?? [];
      let page = state.pending?.nextPage ?? 1;
      let requests = 0;
      if (state.pending) {
        // A live numbered list has no stable cursor. Verify the prior page before
        // trusting the next page, and restart without advancing when the list drifted.
        const boundary = await readPage(page - 1);
        requests++;
        if (
          boundary.total !== total ||
          boundary.rows.length !== previousIds.length ||
          boundary.rows.some((task, index) => task.id !== previousIds[index])
        ) {
          return restart();
        }
      }
      const seen = new Set(previousIds);
      for (; requests < 20; requests++, page++) {
        const result = await readPage(page);
        total ??= result.total;
        if (result.total !== total || rowsRead + result.rows.length > total) return restart();
        if (!result.rows.length) {
          if (rowsRead !== total) return restart();
          return {
            events: [...events].map(([idempotencyKey, payload]) => ({
              payload,
              idempotencyKey
            })),
            updatedState: { projectId, from: until }
          };
        }
        previousIds = [];
        for (const task of result.rows) {
          if (seen.has(task.id)) return restart();
          seen.add(task.id);
          previousIds.push(task.id);
          const created = Date.parse(task.created_at);
          const updated = Date.parse(task.updated_at);
          const output = {
            taskId: task.id,
            projectId,
            taskNumber: task.local_task_id,
            title: task.title,
            status: task.status,
            createdAt: task.created_at,
            updatedAt: task.updated_at
          };
          if (inWindow(created)) {
            const event: Event = { ...output, type: 'task.created' };
            events.set(eventId(event), event);
          }
          if (updated > created && inWindow(updated)) {
            const event: Event = { ...output, type: 'task.updated' };
            events.set(eventId(event), event);
          }
        }
        rowsRead += result.rows.length;
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ payload, idempotencyKey })),
        updatedState: {
          projectId,
          from: state.from,
          pending: { until, nextPage: page, total, rowsRead, previousIds }
        }
      };
    }
  })
  // The project-scoped task search feeds only the polling instance that ran it.
  .routingMatchers(async () => [])
  .build();

const taskTrigger = (key: string, name: string, description: string, type: Event['type']) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(taskEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['projectId', 'taskId', 'status'])
    .matches(payload => {
      const result = eventSchema.safeParse(payload);
      return result.success && result.data.type === type;
    })
    .map(async ({ input }) => {
      const { type, ...output } = input;
      return { type, id: eventId(input), output };
    })
    .build();

export const taskCreated = taskTrigger(
  'task_created',
  'Task Created',
  'Runs when polling finds a new task in the selected BugHerd project.',
  'task.created'
);
export const taskUpdated = taskTrigger(
  'task_updated',
  'Task Updated',
  'Runs when polling observes a later revision of a task in the selected BugHerd project.',
  'task.updated'
);
