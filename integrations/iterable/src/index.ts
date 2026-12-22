import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteUser,
  exportData,
  getChannels,
  getUser,
  listJourneys,
  manageCampaigns,
  manageCatalogs,
  manageLists,
  manageSnippets,
  manageTemplates,
  sendMessage,
  trackEvent,
  trackPurchase,
  updateCart,
  updateSubscriptions,
  upsertUser
} from './tools';
import { emailActivity, systemEmailEvents } from './triggers/email-events';
export let provider = Slate.create({
  spec,
  tools: [
    upsertUser,
    getUser,
    deleteUser,
    trackEvent,
    trackPurchase,
    updateCart,
    manageLists,
    manageCampaigns,
    manageTemplates,
    manageCatalogs,
    manageSnippets,
    sendMessage,
    updateSubscriptions,
    getChannels,
    exportData,
    listJourneys
  ],
  triggerGroups: [systemEmailEvents],
  triggers: [emailActivity],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.iterable.com/api/lists',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.iterable.com/api/v2/status.json'
      }
    })
  }
});
