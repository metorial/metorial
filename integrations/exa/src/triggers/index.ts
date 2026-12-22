import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { eventSchema, families, outputSchema } from './event-schemas';
import { websetsEvents } from './websets-trigger-group';

export { websetsEvents };

export const websetsTriggers = families.map(({ key, name, events }) =>
  SlateTrigger.create(spec, { key, name, description: `Receive ${events.join(', ')} events.` })
    .triggerGroup(websetsEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['eventType', 'resourceId', 'resourceType'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && events.includes(event.data.type);
    })
    .map(async ({ input }) => ({
      type: input.type,
      id: input.id,
      output: {
        eventId: input.id,
        eventType: input.type,
        createdAt: input.createdAt,
        resourceId: input.data.id,
        resourceType: input.data.object,
        resource: input.data
      }
    }))
    .build()
);
