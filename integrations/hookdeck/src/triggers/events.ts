import { parseWithServiceError, SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { hookdeckServiceError } from '../lib/errors';
import { spec } from '../spec';

// Pin the event API independently of the version used by existing tools.
// https://hookdeck.com/docs/api#changelog
const eventApiVersion = '2026-09-01';
const pageSize = 250;
const pageBudget = 10;
const recentCursors = 16;
const settlingMs = 2 * 60_000;
const windowMs = 60 * 60_000;
const id = z.string().min(1).max(128);
const projectId = id.regex(/^tm_[A-Za-z0-9]+$/);
const epoch = z.number().int().min(0).max(8_640_000_000_000_000);
const timestamp = z.iso.datetime({ offset: true });

// https://hookdeck.com/docs/api#retrieve-events
const rowSchema = z.object({
  id: id.regex(/^evt_[A-Za-z0-9]+$/),
  team_id: projectId,
  webhook_id: id,
  source_id: id,
  destination_id: id,
  request_id: id.nullish(),
  status: z.string().min(1),
  created_at: timestamp
});
const pageSchema = z.object({
  models: z.array(rowSchema).max(pageSize),
  pagination: z.object({ next: z.string().min(1).max(1024).nullish() })
});
const eventSchema = z.object({
  eventId: rowSchema.shape.id,
  projectId,
  connectionId: id,
  sourceId: id,
  destinationId: id,
  requestId: id.nullish(),
  status: rowSchema.shape.status,
  createdAt: timestamp
});
const stateSchema = z
  .object({
    version: z.literal(1),
    apiVersion: z.string(),
    completedThrough: epoch,
    projectId: projectId.optional(),
    pending: z
      .object({
        until: epoch,
        cursors: z.array(z.string().min(1).max(1024)).min(1).max(recentCursors)
      })
      .optional()
  })
  .refine(
    state =>
      !state.pending ||
      (state.pending.until > state.completedThrough &&
        state.pending.until - state.completedThrough <= windowMs)
  );

const readPage = (data: unknown) =>
  parseWithServiceError(pageSchema, data, 'Hookdeck returned an invalid event list.');

const createEventClient = (token: string) =>
  new Client({ token, apiVersion: eventApiVersion });

export const hookdeckEvents = triggerGroup(spec, {
  key: 'gateway_events',
  name: 'Gateway Events',
  description: 'Watch new delivery events in a Hookdeck Event Gateway project.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = createEventClient(ctx.auth.token);
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? {
              version: 1 as const,
              apiVersion: eventApiVersion,
              completedThrough: now,
              projectId: readPage(await client.listEvents({ limit: 1 })).models[0]?.team_id,
              pending: undefined
            }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Hookdeck event checkpoint is invalid.'
            );
      const from = saved.completedThrough;
      const until = saved.pending?.until ?? Math.min(now - settlingMs, from + windowMs);
      if (until <= from) {
        return { events: [], updatedState: { ...saved, apiVersion: eventApiVersion } };
      }

      let project = saved.projectId;
      // Re-read the same unfinished window rather than reuse a cursor across API versions.
      const cursors =
        saved.apiVersion === eventApiVersion ? [...(saved.pending?.cursors ?? [])] : [];
      let cursor = cursors.at(-1);
      const events = new Map<string, z.infer<typeof eventSchema>>();
      for (let page = 0; page < pageBudget; page++) {
        const { models, pagination } = readPage(
          await client.listEvents({
            limit: pageSize,
            order_by: 'created_at',
            dir: 'asc',
            created_at: {
              gte: new Date(from).toISOString(),
              lte: new Date(until).toISOString()
            },
            next: cursor
          })
        );
        for (const event of models) {
          project ??= event.team_id;
          if (project !== event.team_id) {
            throw hookdeckServiceError(
              'The Hookdeck event list does not match the saved project.'
            );
          }
          const created = Date.parse(event.created_at);
          if (created < from || created > until) {
            throw hookdeckServiceError(
              'Hookdeck returned an event outside the requested window.'
            );
          }
          if (created === from) continue;
          const key = `${project}:${event.id}`;
          events.set(key, {
            eventId: event.id,
            projectId: project,
            connectionId: event.webhook_id,
            sourceId: event.source_id,
            destinationId: event.destination_id,
            requestId: event.request_id,
            status: event.status,
            createdAt: event.created_at
          });
        }
        cursor = pagination.next ?? undefined;
        if (!cursor) break;
        if (cursors.includes(cursor)) {
          throw hookdeckServiceError('Hookdeck repeated an event list cursor.');
        }
        cursors.push(cursor);
        if (cursors.length > recentCursors) cursors.shift();
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: {
          version: 1,
          apiVersion: eventApiVersion,
          completedThrough: cursor ? from : until,
          projectId: project,
          ...(cursor ? { pending: { until, cursors } } : {})
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const first = readPage(await createEventClient(ctx.auth.token).listEvents({ limit: 1 }))
      .models[0];
    return first ? [{ projectId: first.team_id }] : [];
  })
  .build();

export const eventCreated = SlateTrigger.create(spec, {
  key: 'event_created',
  name: 'Gateway Event Created',
  description: 'A request produces a new delivery event on a Hookdeck connection.'
})
  .triggerGroup(hookdeckEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['projectId', 'connectionId', 'sourceId', 'destinationId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'event.created',
    id: `${input.projectId}:${input.eventId}`,
    output: input
  }))
  .build();
