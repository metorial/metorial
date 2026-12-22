import { Slate } from 'slates';
import { spec } from './spec';
import {
  batchImportContacts,
  createCampaign,
  createContact,
  createList,
  deleteCampaign,
  deleteContact,
  deleteList,
  getAccount,
  getAutomation,
  getCampaign,
  getCampaignStatistics,
  getContact,
  getList,
  listAutomations,
  listCampaigns,
  listContacts,
  listForms,
  listListContacts,
  listLists,
  manageListContacts,
  sendCampaign,
  unsubscribeContact,
  updateCampaign,
  updateContact
} from './tools';
import { contactCreated, contacts } from './triggers/contacts';
import { transactionalEvents, transactionalTriggers } from './triggers/transactional';

export let provider = Slate.create({
  spec,
  tools: [
    createContact,
    getContact,
    listContacts,
    updateContact,
    deleteContact,
    unsubscribeContact,
    batchImportContacts,
    createList,
    listLists,
    listListContacts,
    getList,
    deleteList,
    manageListContacts,
    createCampaign,
    getCampaign,
    getCampaignStatistics,
    listCampaigns,
    updateCampaign,
    deleteCampaign,
    sendCampaign,
    listAutomations,
    getAutomation,
    listForms,
    getAccount
  ],
  triggerGroups: [transactionalEvents, contacts],
  triggers: [...transactionalTriggers, contactCreated]
});
