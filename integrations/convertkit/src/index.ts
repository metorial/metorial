import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createPurchase,
  getAccount,
  getAccountInsights,
  listEmailTemplates,
  listSegments,
  listSubscribers,
  manageBroadcasts,
  manageCustomFields,
  manageForms,
  managePosts,
  managePurchases,
  manageSequenceEmails,
  manageSequences,
  manageSnippets,
  manageSubscriber,
  manageTags
} from './tools';
import { broadcastCompleted, broadcastEvents } from './triggers/broadcasts';

export let provider = Slate.create({
  spec,
  tools: [
    getAccount.build(),
    listSubscribers.build(),
    manageSubscriber.build(),
    manageTags.build(),
    manageForms.build(),
    manageSequences.build(),
    manageBroadcasts.build(),
    manageCustomFields.build(),
    createPurchase.build(),
    managePurchases.build(),
    getAccountInsights.build(),
    listSegments.build(),
    listEmailTemplates.build(),
    managePosts.build(),
    manageSnippets.build(),
    manageSequenceEmails.build()
  ],
  triggerGroups: [broadcastEvents],
  triggers: [broadcastCompleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.convertkit.com/v3/account',
          expectStatus: [401]
        }
      ]
    })
  }
});
