import { Slate } from 'slates';
import { spec } from './spec';
import {
  deleteConversation,
  disconnectCall,
  listAssistants,
  listCampaigns,
  listContacts,
  listConversations,
  listDataSources,
  listForms,
  listWebhooks,
  listWidgets,
  makeCall,
  manageAssistant,
  manageCampaign,
  manageContact,
  manageDataSource,
  manageForm,
  manageWebhook,
  sendMessage,
  whoAmI
} from './tools';
import {
  capturedFormCreated,
  capturedFormEvents,
  conversationCreated,
  conversationEvents
} from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    listAssistants,
    manageAssistant,
    listContacts,
    manageContact,
    listConversations,
    deleteConversation,
    makeCall,
    disconnectCall,
    sendMessage,
    listWidgets,
    listDataSources,
    manageDataSource,
    manageForm,
    listForms,
    manageWebhook,
    listWebhooks,
    manageCampaign,
    listCampaigns,
    whoAmI
  ],
  triggerGroups: [conversationEvents, capturedFormEvents],
  triggers: [conversationCreated, capturedFormCreated]
});
