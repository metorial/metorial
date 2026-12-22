import { Slate } from 'slates';
import { spec } from './spec';
import { tools } from './tools/registry';
import { conversationCreated, conversationEvents } from './triggers/conversations';

export let provider = Slate.create({
  spec,
  tools,
  triggerGroups: [conversationEvents],
  triggers: [conversationCreated]
});
