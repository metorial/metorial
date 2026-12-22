import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  getAdInsights,
  getLeads,
  getPageInsights,
  getPostInsights,
  getPosts,
  getReactions,
  getUserProfile,
  listPages,
  manageComments,
  managePost,
  publishContent,
  searchFacebook,
  sendPageMessage
} from './tools';
import { newPagePost, pagePostEvents } from './triggers/page-posts';

export let provider = Slate.create({
  spec,
  tools: [
    getUserProfile,
    listPages,
    getPosts,
    publishContent,
    managePost,
    manageComments,
    getPageInsights,
    getPostInsights,
    getReactions,
    searchFacebook,
    getAdInsights,
    getLeads,
    sendPageMessage
  ],
  triggerGroups: [pagePostEvents],
  triggers: [newPagePost],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://graph.facebook.com/v21.0/me',
          expectStatus: [400],
          bodyIncludes: 'access token'
        }
      ]
    })
  }
});
