import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const taskId = z.string().regex(/^\d+$/);
const localTimestamp = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
const seenDay = z.string().regex(/^\d{8}$/);
const rowId = z.union([taskId, z.number().int().nonnegative().transform(String)]);
const optionalRowId = z
  .union([rowId, z.literal('')])
  .nullish()
  .transform(value => value || undefined);
const stateSchema = z.object({
  source: z.string(),
  seen: z.array(z.tuple([taskId, seenDay])).max(3000)
});
const output = z.object({
  taskId,
  taskName: z.string(),
  projectId: taskId,
  createdAt: localTimestamp.describe(
    'Creation timestamp as returned by Project Bubble, without a time zone.'
  ),
  creatorId: taskId.optional()
});
const connection = (token: string, domain: unknown) => {
  if (typeof domain !== 'string' || !domain.trim()) {
    throw createApiServiceError(
      'Reconnect with your Project Bubble API key and account domain.'
    );
  }
  return createHash('sha256')
    .update(JSON.stringify([token.trim(), domain.trim().toLowerCase()]))
    .digest('hex');
};
const dayMs = 86_400_000;
const pageSize = 200;
const pageLimit = 5;
const dateParam = (value: string) => value.slice(0, 10).replaceAll('-', '');

const listPage = <Payload>(
  row: z.ZodType<{ id: string; createdAt: string; payload: Payload }>
) =>
  z.object({
    paging: z.object({
      offset: z.coerce.number().int().nonnegative(),
      total_records: z.coerce.number().int().nonnegative()
    }),
    data: z.array(row)
  });
type PageParams = { createdFrom: string; createdTo: string; limit: number; offset: number };
type Observation<Payload> = { id: string; createdAt: string; payload: Payload };
const pollRecentObservations = async <Payload extends Record<string, unknown>>({
  state: rawState,
  source,
  resource,
  schema,
  read,
  warn
}: {
  state: unknown;
  source: string;
  resource: 'task' | 'project';
  schema: ReturnType<typeof listPage<Payload>>;
  read: (query: PageParams) => Promise<unknown>;
  warn: () => void;
}) => {
  let state =
    rawState === null
      ? null
      : parseWithServiceError(
          stateSchema,
          rawState,
          `Invalid Project Bubble ${resource} poll state.`
        );
  if (state && state.source !== source) {
    throw createApiServiceError(`The Project Bubble ${resource} connection changed.`);
  }

  // The API gives account calendar dates with no timezone in the wire format.
  // Use neighboring calendar days without converting row times.
  let now = Date.now();
  let createdFrom = dateParam(new Date(now - dayMs).toISOString());
  let createdTo = dateParam(new Date(now + dayMs).toISOString());
  let rows = new Map<string, Observation<Payload>>();
  let offset = 0;
  for (let page = 0; page < pageLimit; page++) {
    let value = await read({ createdFrom, createdTo, limit: pageSize, offset });
    if (
      value === 'No records found' ||
      z.object({ data: z.literal('No records found') }).safeParse(value).success
    ) {
      if (offset > 0)
        throw createApiServiceError(
          `The Project Bubble ${resource} listing changed during polling.`
        );
      break;
    }
    let result = parseWithServiceError(
      schema,
      value,
      `Project Bubble returned an invalid ${resource} page.`
    );
    if (result.paging.offset !== offset)
      throw createApiServiceError(`Project Bubble returned a different ${resource} page.`);
    let previousCount = rows.size;
    for (let row of result.data) rows.set(row.id, row);
    offset += result.data.length;
    if (offset >= result.paging.total_records) break;
    if (previousCount === rows.size || page === pageLimit - 1) {
      warn();
      throw createApiServiceError(
        `The Project Bubble ${resource} window could not be fully read.`
      );
    }
  }
  let seen = new Map(state?.seen.filter(([, day]) => day >= createdFrom));
  let events = [];
  for (let row of rows.values()) {
    let day = dateParam(row.createdAt);
    if (day < createdFrom || day > createdTo) continue;
    if (state && !seen.has(row.id))
      events.push({ idempotencyKey: row.id, payload: row.payload });
    seen.set(row.id, day);
  }
  if (seen.size > 3000)
    throw createApiServiceError(
      `The Project Bubble ${resource} poll state exceeded its limit.`
    );
  return { events, updatedState: { source, seen: [...seen] } };
};

const tasksPage = listPage(
  z
    .object({
      task_id: rowId,
      task_name: z.string(),
      project_id: rowId,
      date_created: localTimestamp,
      user_id: optionalRowId
    })
    .transform(row => ({
      id: row.task_id,
      createdAt: row.date_created,
      payload: {
        taskId: row.task_id,
        taskName: row.task_name,
        projectId: row.project_id,
        createdAt: row.date_created,
        creatorId: row.user_id
      }
    }))
);

export const taskEvents = triggerGroup(spec, {
  key: 'task_events',
  name: 'Task Events',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      let domain = ctx.auth.domain ?? ctx.config.domain;
      let client = new Client({ token: ctx.auth.token, domain });
      return pollRecentObservations({
        state: ctx.input.state,
        source: String(domain).trim().toLowerCase(),
        resource: 'task',
        schema: tasksPage,
        read: query => client.getTasks(query),
        warn: () => ctx.warn('bubble_plan_tasks_poll_incomplete')
      });
    }
  })
  .routingMatchers(async ({ auth, config }) => [
    {
      connection: connection(auth.token, auth.domain ?? config.domain)
    }
  ])
  .build();

export const taskNewlyObserved = SlateTrigger.create(spec, {
  key: 'task_newly_observed',
  name: 'Task Newly Observed',
  description: 'Reports a task first seen after the initial scan, even if it already existed.'
})
  .triggerGroup(taskEvents)
  .input(output)
  .output(output)
  .eventAttributes(['taskId', 'projectId', 'creatorId'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'task.newly_observed',
    id: input.taskId,
    output: input
  }))
  .build();

const projectOutput = output
  .pick({ projectId: true, createdAt: true, creatorId: true })
  .extend({
    projectName: z.string(),
    clientId: taskId.optional()
  });
const projectsPage = listPage(
  z
    .object({
      project_id: rowId,
      project_name: z.string(),
      date_created: localTimestamp,
      user_id: optionalRowId,
      client_id: optionalRowId
    })
    .transform(row => ({
      id: row.project_id,
      createdAt: row.date_created,
      payload: {
        projectId: row.project_id,
        projectName: row.project_name,
        createdAt: row.date_created,
        creatorId: row.user_id,
        clientId: row.client_id
      }
    }))
);

export const projectEvents = triggerGroup(spec, {
  key: 'project_events',
  name: 'Project Events',
  eventSchema: projectOutput
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      let domain = ctx.auth.domain ?? ctx.config.domain;
      let client = new Client({ token: ctx.auth.token, domain });
      return pollRecentObservations({
        state: ctx.input.state,
        source: String(domain).trim().toLowerCase(),
        resource: 'project',
        schema: projectsPage,
        read: query => client.getProjects(query),
        warn: () => ctx.warn('bubble_plan_projects_poll_incomplete')
      });
    }
  })
  .routingMatchers(async ({ auth, config }) => [
    {
      connection: connection(auth.token, auth.domain ?? config.domain)
    }
  ])
  .build();

export const projectNewlyObserved = SlateTrigger.create(spec, {
  key: 'project_newly_observed',
  name: 'Project Newly Observed',
  description:
    'Reports a project first seen after the initial scan, even if it already existed.'
})
  .triggerGroup(projectEvents)
  .input(projectOutput)
  .output(projectOutput)
  .eventAttributes(['projectId', 'clientId', 'creatorId'])
  .matches(payload => projectOutput.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'project.newly_observed',
    id: input.projectId,
    output: input
  }))
  .build();
