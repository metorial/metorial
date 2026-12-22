import { Slate } from 'slates';
import { spec } from './spec';
import {
  addBroadcastRecipientsTool,
  createBroadcastTool,
  createContactTool,
  deleteContactTool,
  getBusinessTool,
  getChatTool,
  getContactTool,
  getWorkspaceTool,
  listBroadcastsTool,
  listChannelsTool,
  listChatsTool,
  listContactsTool,
  listMessageTemplatesTool,
  listWorkflowsTool,
  sendWhatsAppMessageTool,
  startBroadcastTool,
  triggerWorkflowTool,
  updateChatTool,
  updateContactTool
} from './tools';
import { messageEvents, messageReceived } from './triggers/messages';
export let provider = Slate.create({
  spec,
  tools: [
    getBusinessTool,
    getWorkspaceTool,
    getContactTool,
    getChatTool,
    listContactsTool,
    createContactTool,
    updateContactTool,
    deleteContactTool,
    sendWhatsAppMessageTool,
    listChannelsTool,
    listMessageTemplatesTool,
    createBroadcastTool,
    listBroadcastsTool,
    startBroadcastTool,
    addBroadcastRecipientsTool,
    listChatsTool,
    updateChatTool,
    listWorkflowsTool,
    triggerWorkflowTool
  ],
  triggerGroups: [messageEvents],
  triggers: [messageReceived]
});
