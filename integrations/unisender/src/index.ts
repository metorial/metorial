import { Slate } from 'slates';
import { spec } from './spec';
import {
  cancelCampaign,
  checkEmailDelivery,
  checkSmsDelivery,
  createEmailMessage,
  deleteTag,
  getAccountInfo,
  getCampaignStats,
  getContact,
  getFieldsAndTags,
  getLists,
  getTemplates,
  importContacts,
  launchCampaign,
  listCampaigns,
  listMessages,
  manageFields,
  manageLists,
  manageTemplates,
  sendEmail,
  sendSms,
  sendTestEmail,
  subscribeContact,
  unsubscribeContact,
  updateEmailMessage,
  validateSender
} from './tools';
import {
  accountEvents,
  campaignStatusChanged,
  emailStatusChanged,
  subscriptionChanged
} from './triggers/account-events';
export let provider = Slate.create({
  spec,
  tools: [
    manageLists,
    getLists,
    subscribeContact,
    unsubscribeContact,
    getContact,
    importContacts,
    createEmailMessage,
    updateEmailMessage,
    launchCampaign,
    cancelCampaign,
    getCampaignStats,
    listCampaigns,
    sendEmail,
    sendSms,
    checkEmailDelivery,
    checkSmsDelivery,
    sendTestEmail,
    manageTemplates,
    getTemplates,
    manageFields,
    getFieldsAndTags,
    deleteTag,
    listMessages,
    validateSender,
    getAccountInfo
  ],
  triggerGroups: [accountEvents],
  triggers: [emailStatusChanged, subscriptionChanged, campaignStatusChanged]
});
