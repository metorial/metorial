import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createCampaign,
  createLead,
  deleteCampaign,
  deleteLead,
  getBackgroundJob,
  getCampaign,
  getCampaignAnalytics,
  getCurrentWorkspace,
  getEmail,
  getEmailAccount,
  getLead,
  listCampaigns,
  listEmailAccounts,
  listEmails,
  listLeads,
  manageAccountCampaignMappings,
  manageBlockList,
  manageCustomTags,
  manageEmailAccount,
  manageLeadLabels,
  manageLeadLists,
  moveLeads,
  replyToEmail,
  updateCampaign,
  updateLead,
  verifyEmail
} from './tools';
import { campaignEvents, campaignTriggers } from './triggers/campaign-events';
export let provider = Slate.create({
  spec,
  tools: [
    listCampaigns,
    getCampaign,
    createCampaign,
    updateCampaign,
    deleteCampaign,
    getCampaignAnalytics,
    listLeads,
    getLead,
    createLead,
    updateLead,
    deleteLead,
    moveLeads,
    listEmailAccounts,
    getEmailAccount,
    manageEmailAccount,
    listEmails,
    replyToEmail,
    verifyEmail,
    manageBlockList,
    manageCustomTags,
    manageLeadLabels,
    manageLeadLists,
    manageAccountCampaignMappings,
    getCurrentWorkspace,
    getEmail,
    getBackgroundJob
  ],
  triggerGroups: [campaignEvents],
  triggers: campaignTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.instantly.ai/api/v2/accounts',
          expectStatus: [401]
        }
      ]
    })
  }
});
