import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import {
  conversationEventSchema,
  conversationOutputSchema,
  inboxConversations
} from './conversations-trigger-group';

export let conversationChanges = SlateTrigger.create(spec, {
  key: 'conversation_changes',
  name: 'Inbox Conversation Message Changed',
  description: 'When a message is added to Inbox or changes while in Inbox.'
})
  .triggerGroup(inboxConversations)
  .input(conversationEventSchema)
  .output(conversationOutputSchema)
  .eventAttributes(['folderId', 'conversationId', 'messageId', 'isRead'])
  .matches(payload => conversationEventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: input.id, output: input.message }))
  .build();

export { inboxConversations };
