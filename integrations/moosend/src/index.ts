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
export let provider = Slate.create({
  spec,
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
  triggers: [],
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
