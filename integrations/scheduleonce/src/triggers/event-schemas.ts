import { z } from 'zod';

export let bookingTypes = [
  ['booking.scheduled', 'booking_scheduled', 'Booking Scheduled'],
  ['booking.rescheduled', 'booking_rescheduled', 'Booking Rescheduled'],
  [
    'booking.canceled_then_rescheduled',
    'booking_canceled_then_rescheduled',
    'Booking Canceled then Rescheduled'
  ],
  [
    'booking.canceled_reschedule_requested',
    'booking_canceled_reschedule_requested',
    'Booking Canceled with Reschedule Requested'
  ],
  ['booking.canceled', 'booking_canceled', 'Booking Canceled'],
  ['booking.completed', 'booking_completed', 'Booking Completed'],
  ['booking.no_show', 'booking_no_show', 'Booking No-Show']
] as const;

let id = z.string().min(1);
let reference = z.union([id, z.object({ id }).passthrough()]).nullish();
export let bookingSchema = z
  .object({
    object: z.literal('booking'),
    id,
    status: z.string().nullish(),
    subject: z.string().nullish(),
    starting_time: z.string().nullish(),
    booking_calendar: reference,
    booking_page: reference,
    owner: reference
  })
  .passthrough();

export let envelopeSchema = z.object({
  id,
  object: z.literal('event'),
  type: z.string().min(1),
  creation_time: z.string().datetime({ offset: true }),
  api_version: z.literal('v2'),
  data: z.record(z.string(), z.unknown())
});
