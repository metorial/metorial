import { parseWithServiceError, SlateTrigger } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { bookings } from './bookings-trigger-group';
import { bookingSchema, bookingTypes, envelopeSchema } from './event-schemas';

let outputSchema = z.object({
  bookingId: z.string(),
  notificationId: z.string(),
  occurredAt: z.string(),
  subject: z.string().nullish(),
  status: z.string().nullish(),
  startsAt: z.string().nullish(),
  bookingCalendarId: z.string().nullish(),
  bookingPageId: z.string().nullish(),
  ownerId: z.string().nullish(),
  booking: bookingSchema
});

let refId = (ref: string | { id: string } | null | undefined) =>
  typeof ref === 'string' ? ref : ref?.id;

export let bookingTriggers = bookingTypes.map(([type, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(bookings)
    .input(envelopeSchema.extend({ type: z.literal(type) }))
    .output(outputSchema)
    .eventAttributes(['bookingId', 'status', 'bookingCalendarId', 'bookingPageId', 'ownerId'])
    .matches(payload => {
      let parsed = envelopeSchema.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.type === type &&
        bookingSchema.safeParse(parsed.data.data).success
      );
    })
    .map(async ctx => {
      let booking = parseWithServiceError(
        bookingSchema,
        ctx.input.data,
        'Invalid OnceHub booking details.'
      );
      return {
        type,
        id: ctx.input.id,
        output: {
          bookingId: booking.id,
          notificationId: ctx.input.id,
          occurredAt: ctx.input.creation_time,
          subject: booking.subject,
          status: booking.status,
          startsAt: booking.starting_time,
          bookingCalendarId: refId(booking.booking_calendar),
          bookingPageId: refId(booking.booking_page),
          ownerId: refId(booking.owner),
          booking
        }
      };
    })
    .build()
);
