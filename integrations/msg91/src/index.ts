import { Slate } from 'slates';
import { spec } from './spec';
import {
  createOrUpdateContact,
  deleteContacts,
  getMessagingLogs,
  getPhonebookFields,
  listEmailTemplates,
  listWhatsAppNumbers,
  listWhatsAppTemplates,
  resendOtp,
  runCampaign,
  searchContacts,
  sendEmail,
  sendOtp,
  sendRcsMessage,
  sendSms,
  sendVoiceMessage,
  sendWhatsAppMessage,
  trackEvent,
  validateEmail,
  verifyOtp
} from './tools';
import { smsDeliveryReported, smsDeliveryReports } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    sendSms,
    sendOtp,
    verifyOtp,
    resendOtp,
    sendEmail,
    validateEmail,
    sendWhatsAppMessage,
    sendVoiceMessage,
    sendRcsMessage,
    runCampaign,
    createOrUpdateContact,
    searchContacts,
    deleteContacts,
    getPhonebookFields,
    trackEvent,
    getMessagingLogs,
    listEmailTemplates,
    listWhatsAppNumbers,
    listWhatsAppTemplates
  ],
  triggerGroups: [smsDeliveryReports],
  triggers: [smsDeliveryReported]
});
