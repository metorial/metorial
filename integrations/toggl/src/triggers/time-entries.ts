import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { TogglClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 300_000;
const limit = 1000;
const numericId = z.int().positive();
const instant = z.iso.datetime({ offset: true });
const user = z.object({ id: numericId });
const timeEntry = z.object({
  id: numericId,
  at: instant,
  workspace_id: numericId.nullish(),
  wid: numericId.nullish(),
  project_id: numericId.nullish(),
  task_id: numericId.nullish(),
  description: z.string().nullish(),
  duration: z.int().nullish(),
  start: instant.nullish(),
  stop: instant.nullish(),
  server_deleted_at: instant.nullish()
});
const eventSchema = z.object({
  ownerId: numericId,
  entryId: numericId,
  workspaceId: numericId.nullable(),
  projectId: numericId.nullable(),
  taskId: numericId.nullable(),
  description: z.string().nullable(),
  durationSeconds: z.int().nullable(),
  startedAt: instant.nullable(),
  stoppedAt: instant.nullable(),
  updatedAt: instant
});
const stateSchema = z.object({
  ownerId: numericId,
  startedAt: z.int().nonnegative(),
  through: z.int().nonnegative(),
  seen: z.record(z.string().max(100), z.int().nonnegative())
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.ownerId}:${event.entryId}:${event.updatedAt}`;
const getOwner = async (client: TogglClient) =>
  parseWithServiceError(user, await client.getMe(), 'Toggl Track returned an invalid user.')
    .id;

export const timeEntryChanges = triggerGroup(spec, {
  key: 'time_entry_changes',
  name: 'Time Entry Changes',
  description: 'Watch the connected Toggl Track user’s time entry revisions.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new TogglClient(ctx.auth.token);
      const ownerId = await getOwner(client);
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { ownerId, startedAt: now, through: now, seen: {} }
        };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Toggl Track poll state.'
      );
      if (state.ownerId !== ownerId || state.startedAt > state.through || state.through > now)
        throw createApiServiceError(
          'The Toggl Track poll checkpoint does not match this user or time.'
        );

      const lower = Math.max(state.startedAt, state.through - overlap);
      const rows = parseWithServiceError(
        z.array(z.unknown()),
        await client.getMyTimeEntries({ since: Math.floor(lower / 1000) - 1 }),
        'Toggl Track returned invalid time entry revisions.'
      );
      if (rows.length >= limit) {
        // Toggl's date bounds filter entry start time, not revision time. They
        // cannot show that this truncated revision window was fully consumed.
        ctx.warn({
          reason: 'toggl_time_entry_poll_coverage_gap',
          message:
            'Toggl Track returned at least 1,000 time entries. Some revisions may have been missed; polling resumed from the current time.',
          from: new Date(lower).toISOString(),
          to: new Date(now).toISOString()
        });
        return {
          events: [],
          updatedState: { ownerId, startedAt: now, through: now, seen: {} }
        };
      }
      const response = parseWithServiceError(
        z.array(timeEntry),
        rows,
        'Toggl Track returned invalid time entry revisions.'
      );

      const keepFrom = Math.max(state.startedAt, now - overlap);
      const seen = new Map(Object.entries(state.seen).filter(([, time]) => time >= keepFrom));
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (const record of response) {
        const time = Date.parse(record.at);
        // `since` also returns deleted entries, which are not new or revised ones.
        if (record.server_deleted_at || time < lower || time > now) continue;
        const payload = {
          ownerId,
          entryId: record.id,
          workspaceId: record.workspace_id ?? record.wid ?? null,
          projectId: record.project_id ?? null,
          taskId: record.task_id ?? null,
          description: record.description ?? null,
          durationSeconds: record.duration ?? null,
          startedAt: record.start ?? null,
          stoppedAt: record.stop ?? null,
          updatedAt: record.at
        };
        const key = eventId(payload);
        if (state.seen[key] !== undefined || events.has(key)) continue;
        if (time >= keepFrom) seen.set(key, time);
        events.set(key, { payload, idempotencyKey: key });
      }
      return {
        events: [...events.values()],
        updatedState: { ...state, through: now, seen: Object.fromEntries(seen) }
      };
    }
  })
  .routingMatchers(async ctx => [{ ownerId: await getOwner(new TogglClient(ctx.auth.token)) }])
  .build();

export const timeEntryChanged = SlateTrigger.create(spec, {
  key: 'time_entry_changed',
  name: 'Time Entry Changed',
  description: 'A new or revised time entry was observed for the connected Toggl Track user.'
})
  .triggerGroup(timeEntryChanges)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['ownerId', 'entryId', 'workspaceId', 'projectId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'time_entry.changed',
    id: eventId(input),
    output: input
  }))
  .build();
