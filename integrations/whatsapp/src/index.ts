import { createPublicHealthCheck, Slate } from 'slates';
import { whatsappChatAdapter } from './chat';
import { spec } from './spec';
import {
  createTemplate,
  deleteMedia,
  deleteTemplate,
  getBusinessProfile,
  getMediaUrl,
  getPhoneNumber,
  listPhoneNumbers,
  listTemplates,
  markMessageRead,
  registerPhoneNumber,
  sendInteractiveMessage,
  sendMessage,
  sendTemplateMessage,
  updateBusinessProfile,
  updateTemplate
} from './tools';
import { getFileUrl } from './tools/get-file-url';
import { whatsappWebhookTriggerGroup } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    sendMessage,
    sendInteractiveMessage,
    sendTemplateMessage,
    listTemplates,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    getMediaUrl,
    deleteMedia,
    getBusinessProfile,
    updateBusinessProfile,
    listPhoneNumbers,
    getPhoneNumber,
    registerPhoneNumber,
    markMessageRead,
    getFileUrl
  ],
  adapters: [whatsappChatAdapter],
  triggerGroups: [whatsappWebhookTriggerGroup],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://graph.facebook.com/v21.0/me',
          expectStatus: [400],
          bodyIncludes: 'access token'
        }
      ]
    })
  }
});
