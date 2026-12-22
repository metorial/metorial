import { z } from 'zod';

export let webhookVersion = '2020-11-18';

export let eventTypes = [
  ['event.created', 'event_created', 'Event Created'],
  ['event.requested', 'event_requested', 'Event Requested'],
  ['event.approved', 'event_approved', 'Event Approved'],
  ['event.declined', 'event_declined', 'Event Declined'],
  ['event.rescheduled', 'event_rescheduled', 'Event Rescheduled'],
  ['event.changed', 'event_changed', 'Event Changed'],
  ['event.canceled', 'event_canceled', 'Event Canceled']
] as const;

export let envelopeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  version: z.literal(webhookVersion),
  occurred_at: z.string().datetime({ offset: true }),
  payload: z.record(z.string(), z.unknown())
});

export let eventSchema = z
  .object({
    id: z.string().min(1),
    summary: z.string().nullish(),
    state: z.string().nullish(),
    start_at: z.string().nullish(),
    end_at: z.string().nullish(),
    link: z
      .object({ id: z.string().min(1) })
      .passthrough()
      .nullish()
  })
  .passthrough();

export let changedSchema = z.object({
  event: eventSchema,
  previous_attributes: z.record(z.string(), z.unknown())
});
