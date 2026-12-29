import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const project = z.object({
  projectId: z.number().int().nonnegative(),
  projectName: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp
});
const page = z.object({
  data: z.array(project).max(100),
  pagination: z.object({
    hasMore: z.boolean(),
    totalRecordCount: z.number().int().nonnegative()
  })
});
const state = z
  .object({ through: timestamp, retryUntil: timestamp.optional() })
  .refine(value => value.retryUntil === undefined || value.retryUntil > value.through);
const event = project.extend({ kind: z.enum(['project.created', 'project.updated']) });
const output = project.extend({
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
});
const maxSlice = 60 * 60_000;
const indexingDelay = 2 * 60_000;

export let projectEvents = triggerGroup(spec, {
  key: 'projects',
  name: 'Project Changes',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null) return { events: [], updatedState: { through: now } };
      const { through, retryUntil } = parseWithServiceError(
        state,
        ctx.input.state,
        'Invalid project polling checkpoint.'
      );
      let until = Math.min(
        now - indexingDelay,
        through + maxSlice,
        retryUntil ?? Number.POSITIVE_INFINITY
      );
      if (until <= through) return { events: [] };
      const client = new Client(ctx.auth);

      // The provider page token can expire before the next poll. Only commit
      // complete half-open slices, splitting dense windows before emitting anything.
      for (let attempt = 0; attempt < 8; attempt++) {
        const updated = parseWithServiceError(
          page,
          await client.listProjectsUpdatedInWindow(through, until),
          'Rocketlane returned an invalid project page.'
        );
        // updatedAt moves with every edit, so a project edited after this slice is
        // only found by its creation time.
        const created = updated.pagination.hasMore
          ? undefined
          : parseWithServiceError(
              page,
              await client.listProjectsCreatedInWindow(through, until),
              'Rocketlane returned an invalid project page.'
            );
        if (!created || created.pagination.hasMore) {
          if (until - through <= 1) {
            throw createApiServiceError(
              'More than one page of Rocketlane projects shares the polling checkpoint millisecond.'
            );
          }
          until = through + Math.floor((until - through) / 2);
          continue;
        }
        const inSlice = (value: number) => value >= through && value < until;
        if (
          [updated, created].some(
            result =>
              result.pagination.totalRecordCount !== result.data.length ||
              new Set(result.data.map(row => row.projectId)).size !== result.data.length ||
              result.data.some(row => row.createdAt > row.updatedAt)
          ) ||
          updated.data.some(row => !inSlice(row.updatedAt)) ||
          created.data.some(row => !inSlice(row.createdAt))
        ) {
          throw createApiServiceError(
            'Rocketlane returned an inconsistent project polling page.'
          );
        }
        const rows = new Map(
          [...updated.data, ...created.data].map(row => [row.projectId, row])
        );
        return {
          events: [...rows.values()].map(row => {
            const kind = row.createdAt >= through ? 'project.created' : 'project.updated';
            return { payload: { ...row, kind }, idempotencyKey: eventId(row, kind) };
          }),
          updatedState: { through: until }
        };
      }

      return { events: [], updatedState: { through, retryUntil: until } };
    }
  })
  // Each poll uses only the key for its own registration instance.
  .routingMatchers(async () => [])
  .build();

const eventId = (row: z.infer<typeof project>, kind: z.infer<typeof event>['kind']) =>
  `${kind}:${row.projectId}:${kind === 'project.created' ? row.createdAt : row.updatedAt}`;

const projectTrigger = (key: string, name: string, kind: z.infer<typeof event>['kind']) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(projectEvents)
    .input(event)
    .output(output)
    .eventAttributes(['projectId'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.kind === kind;
    })
    .map(async ({ input }) => ({
      type: input.kind,
      id: eventId(input, input.kind),
      output: {
        projectId: input.projectId,
        projectName: input.projectName,
        createdAt: new Date(input.createdAt).toISOString(),
        updatedAt: new Date(input.updatedAt).toISOString()
      }
    }))
    .build();

export let projectCreated = projectTrigger(
  'project_created',
  'Project Created',
  'project.created'
);
export let projectUpdated = projectTrigger(
  'project_updated',
  'Project Updated',
  'project.updated'
);
