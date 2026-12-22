import { parseWithServiceError, SlateTrigger } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { changedSchema, envelopeSchema, eventSchema, eventTypes } from './event-schemas';
import { events } from './events-trigger-group';

let outputSchema = z.object({
  eventId: z.string(),
  notificationId: z.string(),
  occurredAt: z.string(),
  summary: z.string().nullish(),
  state: z.string().nullish(),
  startAt: z.string().nullish(),
  endAt: z.string().nullish(),
  linkId: z.string().nullish(),
  event: eventSchema,
  previousAttributes: z.record(z.string(), z.unknown()).optional()
});

export let eventTriggers = eventTypes.map(([type, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(events)
    .input(envelopeSchema.extend({ type: z.literal(type) }))
    .output(outputSchema)
    .eventAttributes(['eventId', 'state', 'linkId'])
    .matches(payload => {
      let parsed = envelopeSchema.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.type === type &&
        (type === 'event.changed' ? changedSchema : eventSchema).safeParse(parsed.data.payload)
          .success
      );
    })
    .map(async ctx => {
      let invalid = 'Invalid SavvyCal event details.';
      let changed =
        type === 'event.changed'
          ? parseWithServiceError(changedSchema, ctx.input.payload, invalid)
          : undefined;
      let event =
        changed?.event ?? parseWithServiceError(eventSchema, ctx.input.payload, invalid);
      return {
        type,
        id: ctx.input.id,
        output: {
          eventId: event.id,
          notificationId: ctx.input.id,
          occurredAt: ctx.input.occurred_at,
          summary: event.summary,
          state: event.state,
          startAt: event.start_at,
          endAt: event.end_at,
          linkId: event.link?.id,
          event,
          previousAttributes: changed?.previous_attributes
        }
      };
    })
    .build()
);
