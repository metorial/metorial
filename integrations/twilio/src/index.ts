import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  checkVerification,
  conversationParticipants,
  listCalls,
  listMessages,
  listRecordings,
  listVerifyServices,
  lookupPhoneNumber,
  makeCall,
  manageConversation,
  manageMessagingService,
  managePhoneNumber,
  modifyCall,
  searchPhoneNumbers,
  sendConversationMessage,
  sendMessage,
  sendVerification
} from './tools';
import { inboundMessages, messageReceived } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    sendMessage,
    listMessages,
    makeCall,
    listCalls,
    modifyCall,
    lookupPhoneNumber,
    sendVerification,
    checkVerification,
    searchPhoneNumbers,
    managePhoneNumber,
    manageConversation,
    conversationParticipants,
    sendConversationMessage,
    manageMessagingService,
    listRecordings,
    listVerifyServices
  ],
  triggerGroups: [inboundMessages],
  triggers: [messageReceived],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.twilio.com/2010-04-01/Accounts.json',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.twilio.com/api/v2/status.json'
      }
    })
  }
});
