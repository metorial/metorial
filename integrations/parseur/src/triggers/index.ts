import { SlateTrigger } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { eventNames, eventSchema, mailboxEvents, outputSchema } from './events-trigger-group';

let definitions = [
  ['document_processed', 'document.processed'],
  ['document_processed_flattened', 'document.processed.flattened'],
  ['document_processing_failed', 'document.template_needed'],
  ['document_export_failed', 'document.export_failed'],
  ['table_items_processed', 'table.processed']
] as const;

export let mailboxTriggers = definitions.map(([key, eventType]) => {
  let input = eventSchema.extend({ eventType: z.literal(eventType) });
  return SlateTrigger.create(spec, { key, name: eventNames[eventType] })
    .triggerGroup(mailboxEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['mailboxId', 'documentReference', 'tableFieldId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { eventId, ...output } }) => ({
      id: eventId,
      type: eventType,
      output
    }))
    .build();
});

export { mailboxEvents };
