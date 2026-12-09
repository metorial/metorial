import { createPublicHealthCheck, Slate } from '@slates/provider';
import { messengerChatAdapter, messengerGetFileUrl } from './chat';
import { spec } from './spec';
import {
  getPage,
  getUserProfile,
  handover,
  listConversationMessages,
  listConversations,
  manageProfile,
  senderAction,
  sendMessage,
  sendTemplate,
  uploadAttachment
} from './tools';
import { messengerEventsTriggerGroup } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    sendMessage,
    uploadAttachment,
    sendTemplate,
    manageProfile,
    getUserProfile,
    getPage,
    senderAction,
    handover,
    listConversations,
    listConversationMessages,
    messengerGetFileUrl
  ],
  adapters: [messengerChatAdapter],
  triggerGroups: [messengerEventsTriggerGroup],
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
