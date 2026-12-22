import { Slate } from 'slates';
import { spec } from './spec';
import {
  conversationFeedbackTool,
  getTaskTool,
  listMessagesTool,
  listModelsTool,
  listResourcesTool,
  manageBotTool,
  manageContactTool,
  manageConversationTool,
  manageDatasetTool,
  manageIntegrationTool,
  manageMemoryTool,
  manageSkillsetTool,
  manageSpaceTool,
  sendMessageTool
} from './tools';
import { activityLog, conversationCreated, eventLogged } from './triggers/event-log';

export let provider = Slate.create({
  spec,
  tools: [
    manageBotTool,
    manageConversationTool,
    sendMessageTool,
    manageDatasetTool,
    manageSkillsetTool,
    manageContactTool,
    manageMemoryTool,
    manageIntegrationTool,
    manageSpaceTool,
    listResourcesTool,
    listMessagesTool,
    conversationFeedbackTool,
    listModelsTool,
    getTaskTool
  ],
  triggerGroups: [activityLog],
  triggers: [conversationCreated, eventLogged]
});
