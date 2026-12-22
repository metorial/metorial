import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createNote,
  getCompany,
  getContact,
  getConversation,
  getNotes,
  getSegments,
  listAdmins,
  listCompanies,
  listTeams,
  manageArticles,
  manageCompanies,
  manageContacts,
  manageConversations,
  manageDataAttributes,
  manageEvents,
  manageSubscriptions,
  manageTags,
  manageTickets,
  searchArticles,
  searchContacts,
  searchConversations,
  sendMessage
} from './tools';
import {
  conversationClosed,
  conversationCreated,
  conversationReplied,
  intercomEvents,
  ticketCreated
} from './triggers/events-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    manageContacts,
    getContact,
    searchContacts,
    manageCompanies,
    getCompany,
    listCompanies,
    manageConversations,
    getConversation,
    searchConversations,
    manageTickets,
    manageArticles,
    searchArticles,
    manageTags,
    sendMessage,
    manageEvents,
    listAdmins,
    createNote,
    listTeams,
    getSegments,
    manageDataAttributes,
    manageSubscriptions,
    getNotes
  ],
  triggerGroups: [intercomEvents],
  triggers: [conversationCreated, conversationReplied, conversationClosed, ticketCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.intercom.io/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
