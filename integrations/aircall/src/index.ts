import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createInsightCard,
  downloadCallMedia,
  getCall,
  getCompany,
  getContact,
  getFileUrl,
  getUser,
  listCalls,
  listContacts,
  listNumbers,
  listTags,
  listUsers,
  manageCall,
  manageContact,
  manageTeam,
  manageUser,
  sendMessage,
  startCall
} from './tools';
import { callEvents, callTriggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listCalls,
    getCall,
    manageCall,
    listUsers,
    getUser,
    manageUser,
    startCall,
    listContacts,
    manageContact,
    listNumbers,
    manageTeam,
    listTags,
    sendMessage,
    createInsightCard,
    getCompany,
    getContact,
    downloadCallMedia,
    getFileUrl
  ],
  triggerGroups: [callEvents],
  triggers: callTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.aircall.io/v1/ping',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.aircall.io/api/v2/status.json'
      }
    })
  }
});
