import { Slate } from 'slates';
import { spec } from './spec';
import {
  analyzeMessage,
  cloneAgent,
  createAgent,
  deleteAgent,
  getAccountInfo,
  getAgent,
  getCitation,
  getMessage,
  getMessages,
  getReports,
  listAgents,
  listConversations,
  manageConversation,
  manageDocuments,
  manageLabels,
  manageSettings,
  manageSources,
  sendMessage,
  updateAgent
} from './tools';
import {
  conversationEvents,
  conversationStarted,
  leadCaptured,
  leadEvents,
  messageEvents,
  messageSent
} from './triggers/agent-events';

export let provider = Slate.create({
  spec,
  tools: [
    listAgents,
    createAgent,
    getAgent,
    updateAgent,
    deleteAgent,
    cloneAgent,
    sendMessage,
    listConversations,
    manageConversation,
    getMessage,
    getMessages,
    analyzeMessage,
    manageSources,
    manageDocuments,
    manageSettings,
    manageLabels,
    getReports,
    getCitation,
    getAccountInfo
  ],
  triggerGroups: [conversationEvents, messageEvents, leadEvents],
  triggers: [conversationStarted, messageSent, leadCaptured]
});
