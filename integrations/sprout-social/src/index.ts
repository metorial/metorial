import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createDraftPost,
  getCases,
  getCurrentUser,
  getListeningMessages,
  getListeningMetrics,
  getMessages,
  getMetadata,
  getPostAnalytics,
  getProfileAnalytics,
  getPublishingPost,
  listCustomers,
  uploadMedia
} from './tools';
import { postPublished, publishing } from './triggers/publishing';
export let provider = Slate.create({
  spec,
  tools: [
    listCustomers.build(),
    getCurrentUser.build(),
    getMetadata.build(),
    getProfileAnalytics.build(),
    getPostAnalytics.build(),
    getMessages.build(),
    createDraftPost.build(),
    uploadMedia.build(),
    getListeningMessages.build(),
    getListeningMetrics.build(),
    getCases.build(),
    getPublishingPost.build()
  ],
  triggerGroups: [publishing],
  triggers: [postPublished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.sproutsocial.com/v1/metadata/client',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.sproutsocial.com/api/v2/status.json'
      }
    })
  }
});
