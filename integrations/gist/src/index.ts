import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  batchImportContacts,
  createConversation,
  createOrUpdateContact,
  deleteContact,
  getArticle,
  getBatchImportStatus,
  getContact,
  getConversation,
  getConversationCounts,
  getWorkspace,
  listArticles,
  listCampaigns,
  listContacts,
  listConversationMessages,
  listEvents,
  listSegments,
  listTeams,
  manageArticle,
  manageCampaign,
  manageCart,
  manageCollection,
  manageConversation,
  manageCustomer,
  manageForm,
  manageOrder,
  manageProduct,
  manageStore,
  manageSubscriptionType,
  manageTags,
  replyToConversation,
  searchConversations,
  trackEvent
} from './tools';
import { contactCreated, conversationCreated, newRecords } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    getContact,
    getWorkspace,
    getBatchImportStatus,
    getArticle,
    listConversationMessages,
    listContacts,
    createOrUpdateContact,
    deleteContact,
    batchImportContacts,
    getConversation,
    createConversation,
    replyToConversation,
    searchConversations,
    manageConversation,
    getConversationCounts,
    manageTags,
    trackEvent,
    listEvents,
    listCampaigns,
    manageCampaign,
    manageArticle,
    listArticles,
    manageCollection,
    listSegments,
    manageForm,
    manageSubscriptionType,
    listTeams,
    manageStore,
    manageOrder,
    manageCart,
    manageProduct,
    manageCustomer
  ],
  triggerGroups: [newRecords],
  triggers: [contactCreated, conversationCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.github.com/emojis',
          expectStatus: [200],
          bodyIncludes: '"octocat"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.github.com/user',
          expectStatus: [401],
          bodyIncludes: 'Requires authentication'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.githubstatus.com/api/v2/status.json'
      }
    })
  }
});
