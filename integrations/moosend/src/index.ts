import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  campaignAnalytics,
  createCampaign,
  deleteCampaign,
  getCampaigns,
  getSenders,
  listSubscribers,
  manageCustomField,
  manageMailingList,
  manageSegment,
  manageSubscriber,
  sendCampaign,
  sendTransactionalEmail,
  updateCampaign
} from './tools';
import { campaignEvents, campaignSent } from './triggers';
export let provider = Slate.create({
  spec,
  triggerGroups: [campaignEvents],
  triggers: [campaignSent],
  tools: [
    createCampaign,
    getCampaigns,
    getSenders,
    sendCampaign,
    updateCampaign,
    deleteCampaign,
    campaignAnalytics,
    manageMailingList,
    manageSubscriber,
    listSubscribers,
    manageCustomField,
    manageSegment,
    sendTransactionalEmail
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.moosend.com/v3/lists.json',
          expectStatus: [200],
          bodyIncludes: 'API_KEY_NOT_VALID'
        }
      ]
    })
  }
});
