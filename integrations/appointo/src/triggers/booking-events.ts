import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const pageBudget = 50;
const pollDelay = 60_000;
const overlap = 45 * 60_000;
const seenLimit = 4000;
const idSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const bookingSchema = z.looseObject({
  id: idSchema,
  shop_id: idSchema,
  appointment_id: idSchema,
  created_at: z.iso.datetime({ offset: true }),
  selected_time: z.iso.datetime({ offset: true }).nullish()
});
const eventSchema = z.object({
  kind: z.literal('booking.created'),
  booking: bookingSchema
});
const outputSchema = z.object({
  bookingId: idSchema,
  shopId: idSchema,
  appointmentId: idSchema,
  createdAt: z.iso.datetime({ offset: true }),
  startsAt: z.iso.datetime({ offset: true }).nullable(),
  booking: bookingSchema
});
const legacyCheckpointSchema = z.object({
  version: z.literal(1),
  nextFrom: z.number().int().nonnegative()
});
const checkpointSchema = legacyCheckpointSchema
  .extend({
    version: z.literal(2),
    activation: z.number().int().nonnegative(),
    shopId: idSchema.optional(),
    seen: z.array(seenEntrySchema).max(seenLimit)
  })
  .refine(state => state.activation <= state.nextFrom);
const connectionIdentity = (token: string) =>
  createHash('sha256').update('appointo:booking-poll:').update(token).digest('hex');
const eventId = (booking: z.infer<typeof bookingSchema>) => `${booking.shop_id}:${booking.id}`;
const pollError = (reason: string, message: string) =>
  createApiServiceError(message, { reason: `appointo_poll_${reason}` });

export const bookingEvents = triggerGroup(spec, {
  key: 'booking_events',
  name: 'Booking Events',
  description: 'Watch new bookings that are still upcoming when checked.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state === null)
        return {
          events: [],
          updatedState: { version: 2, activation: now, nextFrom: now, seen: [] }
        };
      const saved = checkpointSchema.safeParse(ctx.input.state);
      const legacy = legacyCheckpointSchema.safeParse(ctx.input.state);
      const state = saved.success
        ? saved.data
        : legacy.success
          ? { ...legacy.data, version: 2 as const, activation: legacy.data.nextFrom, seen: [] }
          : null;
      if (!state)
        throw pollError('invalid_checkpoint', 'The saved Appointo checkpoint is invalid.');
      const until = now - pollDelay;
      if (until <= state.nextFrom) return { events: [] };
      const from = Math.max(state.activation, state.nextFrom - overlap);
      const client = new Client(ctx.auth);
      const observed = new Set<number>();
      const dispatched = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let shopId: number | undefined;
      for (let page = 0; page < pageBudget; page++) {
        const rows = z
          .array(bookingSchema)
          .max(pageSize)
          .safeParse(
            await client.listBookings({
              status: 'upcoming',
              limit: pageSize,
              offset: page * pageSize
            })
          );
        if (!rows.success)
          throw pollError('invalid_response', 'Appointo returned an invalid booking page.');
        for (const booking of rows.data) {
          shopId ??= booking.shop_id;
          if (booking.shop_id !== shopId || observed.has(booking.id))
            throw pollError(
              'inconsistent_page',
              'Appointo returned a different shop or repeated a booking across pages. The checkpoint was not advanced.'
            );
          observed.add(booking.id);
          const created = Date.parse(booking.created_at);
          if (created < from || created >= until) continue;
          const idempotencyKey = eventId(booking);
          const key = seenEntryKey(idempotencyKey);
          if (dispatched.has(key)) continue;
          dispatched.set(key, { key, at: created });
          events.push({ payload: { kind: 'booking.created', booking }, idempotencyKey });
        }
        if (rows.data.length < pageSize) {
          const knownShop = saved.data?.shopId;
          // A replaced key from another shop starts a new baseline.
          if (knownShop && shopId && shopId !== knownShop)
            return {
              events: [],
              updatedState: {
                version: 2,
                shopId,
                activation: until,
                nextFrom: until,
                seen: []
              }
            };
          const seen = pruneSeenEntries(dispatched.values(), {
            cutoff: Math.max(state.activation, until - overlap),
            maxEntries: seenLimit,
            onOverflow: () => {
              throw pollError(
                'state_limit',
                'Too many recent Appointo bookings to remember without duplicates. The checkpoint was not advanced.'
              );
            }
          });
          return {
            events,
            updatedState: { ...state, shopId: shopId ?? knownShop, nextFrom: until, seen }
          };
        }
      }
      // The API documents neither a creation-time filter nor a stable sort. Never
      // advance from an incomplete snapshot or assume that newer records come first.
      throw pollError(
        'page_limit',
        'Appointo returned at least 5,000 upcoming bookings. The scan could not finish and the checkpoint was not advanced.'
      );
    }
  })
  .routingMatchers(async ({ auth }) => [{ connection: connectionIdentity(auth.token) }])
  .build();

export const bookingCreated = SlateTrigger.create(spec, {
  key: 'booking_created',
  name: 'New Upcoming Booking',
  description: 'Receive a new Appointo booking if it is still upcoming when checked.'
})
  .triggerGroup(bookingEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['bookingId', 'shopId', 'appointmentId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.kind,
    id: eventId(input.booking),
    output: {
      bookingId: input.booking.id,
      shopId: input.booking.shop_id,
      appointmentId: input.booking.appointment_id,
      createdAt: input.booking.created_at,
      startsAt: input.booking.selected_time ?? null,
      booking: input.booking
    }
  }))
  .build();
