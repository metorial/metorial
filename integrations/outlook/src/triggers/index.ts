import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { inboxEventSchema, inboxOutputSchema } from './event-schemas';
import { inboxEvents } from './inbox-trigger-group';

function messageTrigger(
  key: string,
  name: string,
  description: string,
  type: 'message.changed' | 'message.removed'
) {
  let inputSchema = inboxEventSchema.extend({
    type: inboxEventSchema.shape.type.extract([type])
  });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(inboxEvents)
    .input(inputSchema)
    .output(inboxOutputSchema)
    .eventAttributes(['folderId', 'messageId', 'conversationId'])
    .matches(payload => inputSchema.safeParse(payload).success)
    .map(async ({ input }) => ({ type: input.type, id: input.id, output: input.message }))
    .build();
}

export let inboxMessageChanged = messageTrigger(
  'inbox_message_changed',
  'Inbox Message Added or Changed',
  'When a message is added to Inbox or changes while in Inbox.',
  'message.changed'
);

export let inboxMessageRemoved = messageTrigger(
  'inbox_message_removed',
  'Inbox Message Removed',
  'When a message is moved out of Inbox or deleted from it.',
  'message.removed'
);

export { inboxEvents };
