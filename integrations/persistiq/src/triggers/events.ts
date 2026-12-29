import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const overlap = 30 * minute;
const outputSchema = z.object({
  id: z.string().min(1),
  eventType: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  data: z.record(z.string(), z.unknown())
});
// The API specification names these fields event_type/created_at, while the provider's
// API reference shows kind/event_at with the event details at the top level.
const rowSchema = z.union([
  z
    .object({
      id: outputSchema.shape.id,
      event_type: outputSchema.shape.eventType,
      created_at: outputSchema.shape.createdAt,
      data: outputSchema.shape.data.optional()
    })
    .transform(({ id, event_type, created_at, data }) => ({
      id,
      eventType: event_type,
      createdAt: created_at,
      data: data ?? {}
    })),
  z
    .looseObject({
      id: outputSchema.shape.id,
      kind: outputSchema.shape.eventType,
      event_at: outputSchema.shape.createdAt
    })
    .transform(({ id, kind, event_at, ...data }) => ({
      id,
      eventType: kind,
      createdAt: event_at,
      data: data as Record<string, unknown>
    }))
]);
const pageSchema = z.object({ events: z.array(rowSchema), has_more: z.boolean() });
const stateSchema = z.object({
  through: z.number().int().nonnegative(),
  seen: z.array(z.tuple([z.string(), z.number()])).max(10_000)
});

export let activityEvents = triggerGroup(spec, {
  key: 'activity_events',
  name: 'Activity Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved PersistIQ activity checkpoint is invalid.'
            );
      let ready = Date.now() - 2 * minute;
      if (state && ready <= state.through) return { events: [] };
      let through = Math.min(ready, (state?.through ?? ready) + 60 * minute);
      let from = (state?.through ?? ready) - overlap;
      let client = new Client(ctx.auth);
      let previous = new Map(state?.seen);
      let scanned = new Set<string>();
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];

      for (let page = 1; page <= 20; page++) {
        let response = parseWithServiceError(
          pageSchema,
          await client.listEvents({
            start_at: new Date(from - 1_000).toISOString(),
            end_at: new Date(through + 1_000).toISOString(),
            page
          }),
          'PersistIQ returned an invalid activity page.'
        );
        for (let row of response.events) {
          if (scanned.has(row.id))
            throw createApiServiceError('PersistIQ repeated an activity while paging.');
          scanned.add(row.id);
          let at = Date.parse(row.createdAt);
          if (at < from || at >= through || previous.has(row.id)) continue;
          previous.set(row.id, at);
          if (state) events.push({ idempotencyKey: row.id, payload: row });
        }
        if (!response.has_more) {
          let seen = [...previous].filter(([, at]) => at >= through - overlap);
          if (seen.length > 10_000)
            throw createApiServiceError(
              'The PersistIQ activity window exceeded its deduplication limit.'
            );
          return { events, updatedState: { through, seen } };
        }
      }
      throw createApiServiceError('The PersistIQ activity window exceeded the page limit.');
    }
  })
  .build();

export let activityRecorded = SlateTrigger.create(spec, {
  key: 'activity_recorded',
  name: 'Activity Recorded'
})
  .triggerGroup(activityEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['id', 'eventType'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'activity.recorded', id: input.id, output: input }))
  .build();
