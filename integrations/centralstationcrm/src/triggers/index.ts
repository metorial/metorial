import { SlateTrigger } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import {
  changedAt,
  changes,
  eventId,
  eventSchema,
  peopleEvents
} from './people-trigger-group';

export { peopleEvents };

const outputSchema = z.object({
  personId: z.number().int().positive(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  occurredAt: z.iso.datetime({ offset: true })
});

export const peopleTriggers = changes.map(change =>
  SlateTrigger.create(spec, {
    key: `person_${change}`,
    name: change === 'created' ? 'Person Created' : 'Person Updated',
    description:
      change === 'created'
        ? 'Detect a person added to CentralStationCRM.'
        : 'Detect the latest edit to an existing CentralStationCRM person.'
  })
    .triggerGroup(peopleEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['personId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.change === change;
    })
    .map(async ctx => ({
      type: `person.${change}`,
      id: eventId(ctx.input),
      output: {
        personId: ctx.input.person.id,
        firstName: ctx.input.person.first_name,
        lastName: ctx.input.person.name,
        occurredAt: changedAt(ctx.input)
      }
    }))
    .build()
);
