import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { SensiboClient } from '../lib/client';
import { spec } from '../spec';

const hour = 3_600_000;
const day = 24 * hour;
const outputSchema = z.object({
  deviceId: z.string().describe('Sensibo device ID'),
  roomName: z.string().optional().describe('Room name of the device'),
  eventTypeId: z.number().optional().describe('Sensibo event type identifier'),
  eventKind: z.string().optional().describe('Kind of event'),
  description: z.string().optional().describe('Human-readable description'),
  occurredAt: z.string().describe('ISO 8601 time of the event'),
  details: z.record(z.string(), z.unknown()).optional().describe('Additional event data')
});
const eventSchema = outputSchema.extend({ eventKey: z.string() });
const deviceSchema = z.looseObject({
  id: z.string().min(1),
  room: z.looseObject({ name: z.string().nullish() }).nullish()
});
const rowSchema = z.looseObject({
  event_id: z.number().nullish(),
  event_kind: z.string().nullish(),
  event_description: z.string().nullish(),
  timestamp: z.string().nullish(),
  time: z.looseObject({ time: z.string().nullish() }).nullish(),
  details: z.unknown().optional()
});
const stateSchema = z.object({
  start: z.number(),
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

// Timestamps without a zone designator are UTC.
let parseTime = (value: string) =>
  Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);

export let deviceEvents = triggerGroup(spec, {
  key: 'device_events',
  name: 'Device Events',
  description: 'Detects new events in the history of your Sensibo devices.',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { start: now, through: now, seen: [] } };
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Sensibo event checkpoint is invalid.'
      );
      let from = Math.max(state.start, state.through - hour);
      let days = Math.min(7, Math.max(1, Math.ceil((now - from) / day)));
      let client = new SensiboClient(ctx.auth.token);
      let devices = parseWithServiceError(
        z.array(deviceSchema),
        await client.listDevices('id,room'),
        'Sensibo returned an invalid device list.'
      );
      let seen = new Map(state.seen);
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let device of devices) {
        for (let item of await client.getDeviceEvents(device.id, days)) {
          let row = rowSchema.safeParse(item);
          if (!row.success) continue;
          let { event_id, event_kind, event_description, details } = row.data;
          let time = row.data.timestamp ?? row.data.time?.time;
          let at = time ? parseTime(time) : Number.NaN;
          if (!Number.isFinite(at) || at < from) continue;
          let eventKey = seenEntryKey(
            JSON.stringify([device.id, event_id, event_kind, event_description, at])
          );
          if (seen.has(eventKey)) continue;
          seen.set(eventKey, at);
          events.push({
            idempotencyKey: eventKey,
            payload: {
              eventKey,
              deviceId: device.id,
              roomName: device.room?.name ?? undefined,
              eventTypeId: event_id ?? undefined,
              eventKind: event_kind ?? undefined,
              description: event_description ?? undefined,
              occurredAt: new Date(at).toISOString(),
              details: z.record(z.string(), z.unknown()).safeParse(details).data
            }
          });
        }
      }
      events.sort((a, b) => a.payload.occurredAt.localeCompare(b.payload.occurredAt));
      return {
        events,
        updatedState: {
          start: state.start,
          through: now,
          seen: [...seen].filter(([, at]) => at >= now - hour)
        }
      };
    }
  })
  .build();

export let deviceEvent = SlateTrigger.create(spec, {
  key: 'device_event',
  name: 'New Device Event',
  description:
    'Fires when a device records a new event, such as an AC state change, a Climate React action or motion.'
})
  .triggerGroup(deviceEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['deviceId', 'eventKind'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { eventKey, ...output } }) => ({
    type: 'device.event',
    id: eventKey,
    output
  }))
  .build();
