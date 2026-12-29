import { SlateTrigger } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import {
  coreEventId,
  coreFamilies,
  envelopeSchema,
  planEnvelopeSchema,
  planEventId,
  planFamilies
} from './event-schemas';
import { organizationEvents, planEventGroup } from './events-trigger-group';

const coreOutput = z.object({
  event: z.string(),
  occurredAt: z.string(),
  webhookId: z.string(),
  data: z.record(z.string(), z.unknown())
});
const planOutput = coreOutput.extend({
  organizationId: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  entityKey: z.string().nullish()
});

export const coreTriggers = coreFamilies.map(({ key, name, events }) =>
  SlateTrigger.create(spec, { key, name, description: `Receives ${events.join(', ')}.` })
    .triggerGroup(organizationEvents)
    .input(envelopeSchema)
    .output(coreOutput)
    .eventAttributes(['event', 'webhookId'])
    .matches(payload => {
      const event = envelopeSchema.safeParse(payload);
      return event.success && events.includes(event.data.event);
    })
    .map(async ({ input }) => ({
      type: input.event,
      id: coreEventId(input),
      output: {
        event: input.event,
        occurredAt: input.event_timestamp,
        webhookId: String(input.hook.id),
        data: input.body
      }
    }))
    .build()
);

export const planTriggers = planFamilies.map(({ key, name, entity, events }) =>
  SlateTrigger.create(spec, { key, name, description: `Receives ${events.join(', ')}.` })
    .triggerGroup(planEventGroup)
    .input(planEnvelopeSchema)
    .output(planOutput)
    .eventAttributes(['event', 'organizationId', 'entityId', 'entityType'])
    .matches(payload => {
      const event = planEnvelopeSchema.safeParse(payload);
      return (
        event.success &&
        event.data.event === event.data.body.event &&
        event.data.body.entity.type === entity &&
        events.includes(event.data.event)
      );
    })
    .map(async ({ input }) => ({
      type: input.event,
      id: planEventId(input),
      output: {
        event: input.event,
        occurredAt: input.body.occurred_at,
        webhookId: String(input.hook.id),
        organizationId: input.body.organization_uuid,
        entityType: input.body.entity.type,
        entityId: input.body.entity.uuid,
        entityKey: input.body.entity.key,
        data: input.body
      }
    }))
    .build()
);

export { organizationEvents, planEventGroup } from './events-trigger-group';
