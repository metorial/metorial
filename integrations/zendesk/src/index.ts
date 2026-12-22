import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createArticle,
  createOrganization,
  createTicket,
  createUser,
  deleteArticle,
  deleteOrganization,
  deleteTicket,
  deleteUser,
  getArticle,
  getOrganization,
  getTicket,
  getUser,
  listArticles,
  listGroups,
  listHelpCenterCategories,
  listMacros,
  listOrganizations,
  listTicketComments,
  listTicketFields,
  listTickets,
  listUsers,
  listViews,
  search,
  updateArticle,
  updateOrganization,
  updateTicket,
  updateUser
} from './tools';
import {
  ticketCommentAdded,
  ticketCreated,
  ticketStatusChanged,
  zendeskTicketEvents
} from './triggers/ticket-events';
export let provider = Slate.create({
  spec,
  tools: [
    createTicket,
    getTicket,
    updateTicket,
    listTickets,
    deleteTicket,
    search,
    listUsers,
    getUser,
    createUser,
    updateUser,
    deleteUser,
    listOrganizations,
    getOrganization,
    createOrganization,
    updateOrganization,
    deleteOrganization,
    listArticles,
    getArticle,
    createArticle,
    updateArticle,
    deleteArticle,
    listViews,
    listGroups,
    listHelpCenterCategories,
    listTicketComments,
    listTicketFields,
    listMacros
  ],
  triggerGroups: [zendeskTicketEvents],
  triggers: [ticketCreated, ticketStatusChanged, ticketCommentAdded],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://z3n.zendesk.com/api/v2/tickets.json',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'zendesk',
        url: 'https://status.zendesk.com/api/incidents/active'
      }
    })
  }
});
