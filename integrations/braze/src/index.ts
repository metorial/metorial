import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteUsers,
  exportUsers,
  getCampaignAnalytics,
  getCampaignDetails,
  getCanvasAnalytics,
  getCanvasDetails,
  getCustomEventAnalytics,
  getKpiAnalytics,
  getPurchaseAnalytics,
  getSegmentAnalytics,
  getSegmentDetails,
  getSubscriptionStatus,
  listCampaigns,
  listCanvases,
  listCatalogs,
  listSegments,
  manageCatalogItems,
  manageCatalogs,
  manageContentBlocks,
  manageEmailList,
  manageEmailTemplates,
  manageSmsInvalidPhoneNumbers,
  manageUserIdentity,
  mergeUsers,
  scheduleMessage,
  sendMessage,
  trackUsers,
  triggerCampaign,
  triggerCanvas,
  updateSubscriptionStatus
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    trackUsers,
    sendMessage,
    triggerCampaign,
    triggerCanvas,
    exportUsers,
    deleteUsers,
    mergeUsers,
    manageUserIdentity,
    listCampaigns,
    getCampaignDetails,
    getCampaignAnalytics,
    listCanvases,
    getCanvasDetails,
    getCanvasAnalytics,
    listSegments,
    getSegmentDetails,
    getSegmentAnalytics,
    updateSubscriptionStatus,
    getSubscriptionStatus,
    manageCatalogs,
    listCatalogs,
    manageCatalogItems,
    manageEmailList,
    manageSmsInvalidPhoneNumbers,
    manageEmailTemplates,
    manageContentBlocks,
    getKpiAnalytics,
    getCustomEventAnalytics,
    getPurchaseAnalytics,
    scheduleMessage
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://rest.iad-01.braze.com/campaigns/list',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.braze.com/api/v2/status.json'
      }
    })
  }
});
