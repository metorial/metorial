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
import { activity, activityTriggers } from './triggers/events';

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
  triggerGroups: [activity],
  triggers: activityTriggers,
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
