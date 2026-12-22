import { Slate } from 'slates';
import { spec } from './spec';
import {
  createCampaign,
  createContact,
  createFund,
  createTransaction,
  deleteCampaign,
  deleteFund,
  getAccount,
  getCampaign,
  getContact,
  getFund,
  getPayout,
  getPlan,
  getTicket,
  getTransaction,
  listCampaignMembers,
  listCampaigns,
  listCampaignTeams,
  listContacts,
  listFunds,
  listPayouts,
  listPlans,
  listTickets,
  listTransactions,
  manageContactTags,
  updateCampaign,
  updateContact,
  updateFund
} from './tools';
import {
  contactCreated,
  events,
  recurringPlanChanged,
  refundCreated,
  ticketCreated,
  transactionSucceeded
} from './triggers/events';
export let provider = Slate.create({
  spec,
  tools: [
    getAccount,
    getFund,
    manageContactTags,
    listCampaigns,
    getCampaign,
    createCampaign,
    updateCampaign,
    deleteCampaign,
    listContacts,
    getContact,
    createContact,
    updateContact,
    listTransactions,
    getTransaction,
    createTransaction,
    listFunds,
    createFund,
    updateFund,
    deleteFund,
    listPlans,
    getPlan,
    listTickets,
    getTicket,
    listPayouts,
    getPayout,
    listCampaignMembers,
    listCampaignTeams
  ],
  triggerGroups: [events],
  triggers: [
    transactionSucceeded,
    contactCreated,
    ticketCreated,
    refundCreated,
    recurringPlanChanged
  ]
});
