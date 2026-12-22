import {
  createApiServiceError,
  createHmacSignature,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { PlanyoClient } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const overlap = 120 * minute;
const maxEntries = 10_000;
const numericId = z
  .union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
  .transform(String);
const wallTime = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/);
const actionSchema = z.object({
  reservation_id: numericId,
  resource_id: numericId,
  resource_name: z.string().nullish(),
  moderator_id: z.union([numericId, z.literal('')]).nullish(),
  comments: z.string().nullish(),
  time: wallTime
});
const actionLogSchema = z.object({
  results: z.array(z.object({ event_type: numericId }).passthrough()).max(maxEntries)
});
const actionEvents = [
  'reservation.confirmed',
  'reservation.cancelled',
  'reservation.modified'
] as const;
const actionByCode: Readonly<Record<string, (typeof actionEvents)[number]>> = {
  '1': 'reservation.confirmed',
  '3': 'reservation.confirmed',
  '2': 'reservation.cancelled',
  '4': 'reservation.cancelled',
  '5': 'reservation.cancelled',
  '14': 'reservation.cancelled',
  '13': 'reservation.modified',
  '18': 'reservation.modified'
};
const outputSchema = z.object({
  reservationId: z.string(),
  resourceId: z.string(),
  resourceName: z.string().nullish(),
  siteId: z.string().optional(),
  actionCode: z.number().int(),
  localTime: wallTime,
  timeZone: z.string()
});
const eventSchema = outputSchema.extend({
  event: z.enum(actionEvents),
  eventKey: z.string().min(1)
});
const stateSchema = z.object({
  firstFrom: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(maxEntries)
});

export let reservationEvents = triggerGroup(spec, {
  key: 'reservation_events',
  name: 'Reservation Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Planyo reservation checkpoint is invalid.'
            );
      let now = Date.now();
      let readyThrough = now - 2 * minute;
      if (state && readyThrough <= state.through) return { events: [] };
      let firstFrom = state?.firstFrom ?? readyThrough - 30 * minute;
      let from = Math.max(firstFrom, (state?.through ?? readyThrough) - overlap);
      let through = Math.min(readyThrough, (state?.through ?? readyThrough) + 60 * minute);
      let client = new PlanyoClient(ctx.auth, ctx.config);
      let { timezone: timeZone } = parseWithServiceError(
        z.object({ timezone: z.string().min(1) }),
        await client.getSiteInfo(),
        'Planyo did not return the reservation site time zone.'
      );
      let clock: Intl.DateTimeFormat;
      try {
        clock = new Intl.DateTimeFormat('sv-SE', {
          timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23'
        });
      } catch {
        throw createApiServiceError('Planyo returned an unsupported site time zone.');
      }

      // Planyo accepts minute-resolution local times. Look across the entire
      // interval so a fall-back transition cannot invert the range.
      let localBounds = [clock.format(from), clock.format(through + minute)];
      for (let at = from + minute; at < through; at += minute) {
        localBounds.push(clock.format(at));
      }
      localBounds.sort();
      let start = localBounds[0]!;
      let end = localBounds[localBounds.length - 1]!;
      let { results } = parseWithServiceError(
        actionLogSchema,
        await client.call('get_reservation_actions', { start_time: start, end_time: end }),
        'Planyo returned an invalid reservation action log or exceeded the polling limit.'
      );
      let seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (let row of results) {
        let event = actionByCode[row.event_type];
        if (!event) continue;
        let action = parseWithServiceError(
          actionSchema,
          row,
          'Planyo returned an invalid reservation action.'
        );
        let localTime = action.time.length === 16 ? `${action.time}:00` : action.time;
        if (localTime < `${start}:00` || localTime >= `${end}:00`) continue;
        // The log has no action ID. Key the fingerprint so identical public
        // fields can distinguish private comments without exposing their text.
        let key = createHmacSignature({
          secret: ctx.auth.token,
          digest: 'hex',
          payload: JSON.stringify([
            'planyo-reservation-action-v1',
            ctx.config.siteId ?? '',
            action.reservation_id,
            action.resource_id,
            row.event_type,
            localTime,
            action.moderator_id || '',
            action.comments ?? ''
          ])
        }).slice(0, 32);
        if (seen.has(key)) continue;
        seen.set(key, { key, at: through });
        if (state)
          events.push({
            payload: {
              event,
              eventKey: key,
              reservationId: action.reservation_id,
              resourceId: action.resource_id,
              resourceName: action.resource_name,
              siteId: ctx.config.siteId,
              actionCode: Number(row.event_type),
              localTime,
              timeZone
            },
            idempotencyKey: key
          });
      }

      return {
        events,
        updatedState: {
          firstFrom,
          through,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - 2 * overlap,
            maxEntries,
            onOverflow: dropped =>
              ctx.warn(`planyo_reservation_seen_limit: dropped ${dropped} entries`)
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { site: ctx.config.siteId ?? seenEntryKey(`planyo:${ctx.auth.token}`) }
  ])
  .build();

let reservationTrigger = (key: string, name: string, type: (typeof actionEvents)[number]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(reservationEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['reservationId', 'resourceId', 'siteId', 'actionCode'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === type;
    })
    .map(async ({ input: { event, eventKey, ...output } }) => ({
      type: event,
      id: eventKey,
      output
    }))
    .build();

export let reservationConfirmed = reservationTrigger(
  'reservation_confirmed',
  'Reservation Confirmed',
  'reservation.confirmed'
);
export let reservationCancelled = reservationTrigger(
  'reservation_cancelled',
  'Reservation Cancelled',
  'reservation.cancelled'
);
export let reservationModified = reservationTrigger(
  'reservation_modified',
  'Reservation Modified',
  'reservation.modified'
);
