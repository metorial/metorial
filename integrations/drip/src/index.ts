import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteSubscriber,
  getCurrentUser,
  getEmailMetrics,
  getSubscriber,
  listAccounts,
  listBroadcasts,
  listCampaignSubscriptions,
  listConversions,
  listCustomFields,
  listEventActions,
  listForms,
  listSegments,
  listSubscribers,
  manageBroadcast,
  manageCampaign,
  manageCart,
  manageOrder,
  manageProduct,
  manageSubscriber,
  manageTags,
  manageWorkflow,
  recordEvent,
  unsubscribe
} from './tools';
import { subscriberCreated, subscriberEvents } from './triggers';
export let provider = Slate.create({
  spec,
  triggerGroups: [subscriberEvents],
  triggers: [subscriberCreated],
  tools: [
    getCurrentUser,
    listCampaignSubscriptions,
    manageSubscriber,
    getSubscriber,
    listSubscribers,
    deleteSubscriber,
    unsubscribe,
    manageTags,
    manageCampaign,
    manageWorkflow,
    recordEvent,
    listEventActions,
    manageOrder,
    manageCart,
    manageProduct,
    listBroadcasts,
    manageBroadcast,
    listSegments,
    getEmailMetrics,
    listConversions,
    listCustomFields,
    listForms,
    listAccounts
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.getdrip.com/v2/accounts',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.drip.com/api/v2/status.json'
      }
    })
  }
});
