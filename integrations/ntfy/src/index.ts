import { Slate } from 'slates';
import { spec } from './spec';
import { getCurrentUser, pollMessages, publishMessage, updateNotification } from './tools';
import { messageEvents, messagePublished } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [publishMessage, pollMessages, updateNotification, getCurrentUser],
  triggerGroups: [messageEvents],
  triggers: [messagePublished]
});
