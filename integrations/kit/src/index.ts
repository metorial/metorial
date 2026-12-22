import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addSubscriberToForm,
  createSubscriber,
  getAccount,
  getAccountStats,
  getBroadcastLinkClicks,
  getBroadcastStats,
  getSubscriber,
  getSubscriberStats,
  listBroadcastStats,
  listEmailTemplates,
  listFormSubscribers,
  listForms,
  listSegments,
  listSubscribers,
  listSubscriberTags,
  listTagSubscribers,
  manageBroadcasts,
  manageCustomFields,
  managePosts,
  managePurchases,
  manageSequenceEmails,
  manageSequences,
  manageSnippets,
  manageTags,
  tagSubscriber,
  unsubscribe,
  updateSubscriber
} from './tools';
import { subscriberEvents, subscriberTriggers } from './triggers/subscriber-events';

export let provider = Slate.create({
  spec,
  tools: [
    getAccount,
    getAccountStats,
    listSubscribers,
    getSubscriber,
    createSubscriber,
    updateSubscriber,
    unsubscribe,
    getSubscriberStats,
    listSubscriberTags,
    manageTags,
    tagSubscriber,
    listTagSubscribers,
    manageCustomFields,
    listForms,
    listFormSubscribers,
    addSubscriberToForm,
    manageBroadcasts,
    getBroadcastStats,
    listBroadcastStats,
    getBroadcastLinkClicks,
    manageSequences,
    manageSequenceEmails,
    listSegments,
    managePurchases,
    listEmailTemplates,
    managePosts,
    manageSnippets
  ],
  triggerGroups: [subscriberEvents],
  triggers: subscriberTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.kit.com/v4/account',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.kit.com/api/v2/status.json'
      }
    })
  }
});
