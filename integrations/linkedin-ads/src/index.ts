import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createCampaign,
  createCampaignGroup,
  createConversionRule,
  createCreative,
  getAdAccount,
  getAdAnalytics,
  getCampaign,
  getCampaignGroup,
  getCreative,
  getCurrentUser,
  getLeadFormResponses,
  listAdAccounts,
  listCampaignGroups,
  listCampaigns,
  listConversionRules,
  listCreatives,
  listLeadForms,
  sendConversionEvents,
  updateCampaign,
  updateCampaignGroup,
  updateCreative
} from './tools';
import { leadSubmitted, sponsoredLeads } from './triggers/sponsored-leads';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    getCampaignGroup,
    getCreative,
    listAdAccounts,
    getAdAccount,
    listCampaignGroups,
    createCampaignGroup,
    updateCampaignGroup,
    listCampaigns,
    getCampaign,
    createCampaign,
    updateCampaign,
    listCreatives,
    createCreative,
    updateCreative,
    getAdAnalytics,
    listConversionRules,
    createConversionRule,
    sendConversionEvents,
    listLeadForms,
    getLeadFormResponses
  ],
  triggerGroups: [sponsoredLeads],
  triggers: [leadSubmitted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.linkedin.com/rest/adAccounts',
          expectStatus: [401]
        }
      ]
    })
  }
});
