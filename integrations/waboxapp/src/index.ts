import { Slate } from 'slates';
import { spec } from './spec';
import { getAccountStatusTool, sendMessageTool } from './tools';
import { messageEvents, messageReceived } from './triggers/messages';
export let provider = Slate.create({
  spec,
  tools: [sendMessageTool, getAccountStatusTool],
  triggerGroups: [messageEvents],
  triggers: [messageReceived]
});
