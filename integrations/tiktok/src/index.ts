import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createAdGroup,
  getAdGroups,
  getAdReport,
  getAds,
  getCampaigns,
  getCreatorInfo,
  getPublishStatus,
  getUserProfile,
  listAdvertisers,
  listVideos,
  manageCampaign,
  postPhoto,
  postVideo,
  queryVideos
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    getUserProfile,
    listVideos,
    queryVideos,
    getCreatorInfo,
    postVideo,
    postPhoto,
    getPublishStatus,
    listAdvertisers,
    getCampaigns,
    manageCampaign,
    getAdGroups,
    createAdGroup,
    getAds,
    getAdReport
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://open.tiktokapis.com/v2/user/info/',
          expectStatus: [401]
        }
      ]
    })
  }
});
