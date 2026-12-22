import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addLeadToCampaign,
  createCampaign,
  deleteLead,
  getActivities,
  getCampaign,
  getCampaignSequences,
  getCampaignStats,
  getDatabaseFilters,
  getLead,
  getTeamInfo,
  listCampaignLeads,
  listCampaigns,
  manageSubscriptions,
  manageUnsubscribes,
  searchPeopleDatabase,
  updateCampaign,
  updateLead
} from './tools';
import { activityEvents, emailActivity, leadLifecycle } from './triggers/events';
export let provider = Slate.create({
  spec,
  tools: [
    listCampaigns,
    getCampaign,
    createCampaign,
    updateCampaign,
    getCampaignStats,
    addLeadToCampaign,
    getLead,
    listCampaignLeads,
    updateLead,
    deleteLead,
    getActivities,
    manageUnsubscribes,
    searchPeopleDatabase,
    getTeamInfo,
    manageSubscriptions,
    getDatabaseFilters,
    getCampaignSequences
  ],
  triggerGroups: [activityEvents],
  triggers: [emailActivity, leadLifecycle],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.lemlist.com/api/team',
          expectStatus: [400],
          bodyIncludes: 'no api key provided'
        }
      ]
    })
  }
});
