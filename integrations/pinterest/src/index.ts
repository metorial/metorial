import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createPin,
  deletePin,
  getAnalytics,
  getPin,
  getTerms,
  getTrends,
  getUserAccount,
  listAdAccounts,
  listBoards,
  listCampaigns,
  listCatalogs,
  listPins,
  manageAudience,
  manageBoard,
  manageBoardSection,
  savePin,
  searchPins,
  sendConversions,
  updatePin
} from './tools';
import { campaignCreated, campaignEvents } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    createPin,
    getPin,
    listPins,
    updatePin,
    deletePin,
    manageBoard,
    listBoards,
    manageBoardSection,
    getUserAccount,
    getAnalytics,
    listAdAccounts,
    listCampaigns,
    sendConversions,
    listCatalogs,
    getTrends,
    getTerms,
    searchPins,
    manageAudience,
    savePin
  ],
  triggerGroups: [campaignEvents],
  triggers: [campaignCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.pinterest.com/v5/user_account',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.pinterest.com/api/v2/status.json'
      }
    })
  }
});
