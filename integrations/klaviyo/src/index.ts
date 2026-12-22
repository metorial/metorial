import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createUpdateProfile,
  getAccount,
  getEvents,
  getFlows,
  getForms,
  getListSegmentProfiles,
  getMetrics,
  getProfiles,
  getSegments,
  manageCampaigns,
  manageCatalogItems,
  manageCoupons,
  manageImages,
  manageLists,
  manageSubscriptions,
  manageTags,
  manageTemplates,
  queryMetricAggregates,
  queryReports,
  requestProfileDeletion,
  trackEvent,
  updateFlowStatus
} from './tools';
import { smsEvents, smsReceived } from './triggers';
export let provider = Slate.create({
  spec,
  triggerGroups: [smsEvents],
  triggers: [smsReceived],
  tools: [
    getAccount,
    getProfiles,
    createUpdateProfile,
    manageSubscriptions,
    manageLists,
    getListSegmentProfiles,
    getSegments,
    manageCampaigns,
    getFlows,
    updateFlowStatus,
    trackEvent,
    getEvents,
    getMetrics,
    queryMetricAggregates,
    queryReports,
    manageCatalogItems,
    getForms,
    manageImages,
    manageTemplates,
    manageTags,
    manageCoupons,
    requestProfileDeletion
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://a.klaviyo.com/api/accounts',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.klaviyo.com/api/v2/status.json'
      }
    })
  }
});
