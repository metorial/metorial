import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addThread,
  createConversation,
  createCustomer,
  deleteConversation,
  deleteCustomer,
  downloadConversationAttachment,
  getConversation,
  getCustomer,
  getReport,
  listConversations,
  listCustomers,
  listMailboxes,
  listSatisfactionRatings,
  listTeams,
  listUsers,
  manageDocs,
  manageOrganization,
  manageTags,
  manageWorkflow,
  updateConversation,
  updateCustomer
} from './tools';
import { conversationCreated, conversationEvents } from './triggers/conversations';
export let provider = Slate.create({
  spec,
  tools: [
    listConversations,
    getConversation,
    createConversation,
    updateConversation,
    deleteConversation,
    addThread,
    downloadConversationAttachment,
    listCustomers,
    getCustomer,
    createCustomer,
    updateCustomer,
    deleteCustomer,
    manageOrganization,
    listMailboxes,
    manageTags,
    listUsers,
    listTeams,
    manageWorkflow,
    getReport,
    listSatisfactionRatings,
    manageDocs
  ],
  triggerGroups: [conversationEvents],
  triggers: [conversationCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.helpscout.net/v2/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.helpscout.com/api/v2/status.json'
      }
    })
  }
});
