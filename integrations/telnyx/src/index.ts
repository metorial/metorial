import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  callAction,
  dialCall,
  getBalance,
  getFax,
  getFileUrl,
  getMessage,
  listConnections,
  listPhoneNumbers,
  manageMessagingProfile,
  managePhoneNumber,
  manageSimCard,
  manageVerifyProfile,
  numberLookup,
  orderPhoneNumbers,
  searchPhoneNumbers,
  sendFax,
  sendMessage,
  sendVerification,
  verifyCode
} from './tools';
import { messageEvents, triggers } from './triggers';

export let provider = Slate.create({
  spec,
  triggerGroups: [messageEvents],
  triggers,
  tools: [
    sendMessage,
    getMessage,
    searchPhoneNumbers,
    orderPhoneNumbers,
    listPhoneNumbers,
    managePhoneNumber,
    sendVerification,
    verifyCode,
    manageVerifyProfile,
    numberLookup,
    sendFax,
    dialCall,
    callAction,
    manageMessagingProfile,
    manageSimCard,
    getBalance,
    listConnections,
    getFax,
    getFileUrl
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.telnyx.com/v2/balance',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.telnyx.com/api/v2/status.json'
      }
    })
  }
});
