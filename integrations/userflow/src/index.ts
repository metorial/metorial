import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createOrUpdateGroup,
  createOrUpdateUser,
  deleteGroup,
  deleteUser,
  getContent,
  getGroup,
  getUser,
  listAttributeDefinitions,
  listContent,
  listContentSessions,
  listEventDefinitions,
  listGroups,
  listUsers,
  manageWebhookSubscription,
  removeGroupMembership,
  trackEvent
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    createOrUpdateUser,
    getUser,
    listUsers,
    deleteUser,
    createOrUpdateGroup,
    getGroup,
    listGroups,
    deleteGroup,
    removeGroupMembership,
    trackEvent,
    listEventDefinitions,
    listAttributeDefinitions,
    listContent,
    listContentSessions,
    getContent,
    manageWebhookSubscription
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.userflow.com/users',
          expectStatus: [401]
        }
      ]
    })
  }
});
