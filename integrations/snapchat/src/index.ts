import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  addUsersToSegment,
  createMedia,
  deleteCampaign,
  getAudienceSize,
  getBidEstimate,
  getCampaignStats,
  getFundingSources,
  listAdAccounts,
  listAdSquads,
  listAds,
  listAudienceSegments,
  listCampaigns,
  listCreatives,
  listOrganizations,
  manageAd,
  manageAdSquad,
  manageAudienceSegment,
  manageCampaign,
  manageCreative,
  managePixel,
  sendConversionEvent
} from './tools';
import { leadFormEvents, leadSubmitted } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listOrganizations,
    listAdAccounts,
    listCampaigns,
    manageCampaign,
    deleteCampaign,
    listAdSquads,
    manageAdSquad,
    listAds,
    manageAd,
    listCreatives,
    manageCreative,
    createMedia,
    listAudienceSegments,
    manageAudienceSegment,
    addUsersToSegment,
    getCampaignStats,
    sendConversionEvent,
    managePixel,
    getFundingSources,
    getAudienceSize,
    getBidEstimate
  ],
  triggerGroups: [leadFormEvents],
  triggers: [leadSubmitted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://adsapi.snapchat.com/v1/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
