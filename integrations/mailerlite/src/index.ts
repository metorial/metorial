import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createCampaign,
  createOrUpdateSubscriber,
  deleteCampaign,
  deleteSubscriber,
  getCampaignReport,
  getSubscriber,
  getSubscriberActivity,
  listAutomations,
  listCampaignLanguages,
  listCampaigns,
  listForms,
  listGroups,
  listSegments,
  listSubscribers,
  listTimezones,
  manageCustomField,
  manageGroup,
  manageGroupSubscribers,
  manageWebhook,
  scheduleOrSendCampaign,
  updateCampaign
} from './tools';
import { accountEvents, campaignSent, subscriberCreated } from './triggers/account-events';

export let provider = Slate.create({
  spec,
  tools: [
    createOrUpdateSubscriber,
    listSubscribers,
    getSubscriber,
    deleteSubscriber,
    getSubscriberActivity,
    manageGroup,
    listGroups,
    manageGroupSubscribers,
    listSegments,
    manageCustomField,
    createCampaign,
    updateCampaign,
    listCampaigns,
    scheduleOrSendCampaign,
    deleteCampaign,
    getCampaignReport,
    listAutomations,
    listForms,
    manageWebhook,
    listTimezones,
    listCampaignLanguages
  ],
  triggerGroups: [accountEvents],
  triggers: [subscriberCreated, campaignSent],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://connect.mailerlite.com/api/subscribers',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.mailerlite.com/api/v2/status.json'
      }
    })
  }
});
