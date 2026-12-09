import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  checkContactSuppression,
  createContact,
  deleteContact,
  findContact,
  getCurrentTeam,
  listContactProperties,
  listMailingLists,
  listTransactionalEmails,
  sendEvent,
  sendTransactionalEmail,
  updateContact
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    createContact,
    checkContactSuppression,
    getCurrentTeam,
    updateContact,
    findContact,
    deleteContact,
    sendEvent,
    sendTransactionalEmail,
    listMailingLists,
    listContactProperties,
    listTransactionalEmails
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://app.loops.so/api/v1/api-key',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.loops.so/api/v2/status.json'
      }
    })
  }
});
