import { SlateTrigger } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { entities, eventSchema, recordEvents } from './records-trigger-group';

export { recordEvents };

const outputSchema = eventSchema.omit({ deliveryKey: true }).extend({ recordId: z.string() });

export const recordTriggers = entities.map(entity =>
  SlateTrigger.create(spec, {
    key: `${entity.toLowerCase()}_changed`,
    name: `${entity} Changed`,
    description: `Receive an EspoCRM ${entity.toLowerCase()} creation, update, or deletion.`
  })
    .triggerGroup(recordEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['recordId', 'action'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.entity === entity;
    })
    .map(async ctx => ({
      type: `${entity.toLowerCase()}.${ctx.input.action}`,
      id: ctx.input.deliveryKey,
      output: {
        entity,
        action: ctx.input.action,
        recordId: ctx.input.record.id,
        record: ctx.input.record
      }
    }))
    .build()
);
