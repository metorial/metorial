import { Slate } from 'slates';
import { spec } from './spec';
import {
  createTicketTool,
  deleteCustomerTool,
  getChannelTool,
  getCustomerMessagesTool,
  getCustomerTool,
  getTicketTool,
  listAgentsTool,
  listChannelsTool,
  listCustomersTool,
  listTicketsTool,
  listWhatsAppTemplatesTool,
  sendCustomerTextTool,
  sendMessageTool,
  sendWhatsAppTemplateTool,
  updateCustomerTool,
  updateTicketTool
} from './tools';
import {
  agentAssigned,
  agentUnassigned,
  channelMessages,
  messageReceived
} from './triggers/messages';

export let provider = Slate.create({
  spec,
  tools: [
    listCustomersTool.build(),
    getCustomerTool.build(),
    getCustomerMessagesTool.build(),
    updateCustomerTool.build(),
    deleteCustomerTool.build(),
    sendMessageTool.build(),
    sendCustomerTextTool.build(),
    sendWhatsAppTemplateTool.build(),
    listWhatsAppTemplatesTool.build(),
    listChannelsTool.build(),
    getChannelTool.build(),
    listTicketsTool.build(),
    getTicketTool.build(),
    createTicketTool.build(),
    updateTicketTool.build(),
    listAgentsTool.build()
  ],
  triggerGroups: [channelMessages],
  triggers: [messageReceived, agentAssigned, agentUnassigned]
});
