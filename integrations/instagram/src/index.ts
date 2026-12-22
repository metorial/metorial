import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  getInsightsTool,
  getMediaTool,
  getMentionsTool,
  getProfileTool,
  getPublishingLimitTool,
  getStoriesTool,
  manageCommentsTool,
  publishMediaTool,
  searchHashtagsTool,
  sendMessageTool
} from './tools';
import { mediaEvents, newMedia } from './triggers/media';

export let provider = Slate.create({
  spec,
  tools: [
    getProfileTool,
    getMediaTool,
    publishMediaTool,
    manageCommentsTool,
    getInsightsTool,
    searchHashtagsTool,
    sendMessageTool,
    getMentionsTool,
    getStoriesTool,
    getPublishingLimitTool
  ],
  triggerGroups: [mediaEvents],
  triggers: [newMedia],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://graph.instagram.com/me',
          expectStatus: [400],
          bodyIncludes: 'Invalid OAuth 2.0 Access Token'
        }
      ]
    })
  }
});
