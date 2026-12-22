import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import {
  crmEvents,
  entities,
  eventId,
  eventSchema,
  supportsReason
} from './crm-trigger-group';

export { crmEvents };

export const crmTriggers = entities.map(entity => {
  const label = entity.charAt(0).toUpperCase() + entity.slice(1);
  return SlateTrigger.create(spec, {
    key: `${entity}_changed`,
    name: `${label} Changed`,
    description: `Receive changes to a OnePageCRM ${entity}.`
  })
    .triggerGroup(crmEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['recordId', 'reason'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        event.data.entity === entity &&
        event.data.recordId === event.data.record.id &&
        supportsReason(entity, event.data.reason)
      );
    })
    .map(async ctx => ({
      type: `${entity}.${ctx.input.reason}`,
      id: eventId(ctx.input),
      output: ctx.input
    }))
    .build();
});
