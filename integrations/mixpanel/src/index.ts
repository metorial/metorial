import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  exportEvents,
  getActivityFeed,
  getTopEvents,
  importEvents,
  listCohorts,
  listEventProperties,
  listEventPropertyValues,
  listFunnels,
  manageAnnotations,
  manageGroupProfile,
  manageIdentities,
  manageUserProfile,
  queryEventCounts,
  queryEventPropertyValues,
  queryFunnel,
  queryInsights,
  queryProfiles,
  queryRetention,
  querySegmentation,
  trackEvents
} from './tools';
import {
  cohortMembersAdded,
  cohortMembership,
  cohortMembersRemoved
} from './triggers/cohort-membership';

export let provider = Slate.create({
  spec,
  tools: [
    importEvents,
    trackEvents,
    manageUserProfile,
    manageGroupProfile,
    querySegmentation,
    queryFunnel,
    listFunnels,
    queryRetention,
    queryProfiles,
    exportEvents,
    manageAnnotations,
    manageIdentities,
    getActivityFeed,
    getTopEvents,
    queryEventCounts,
    queryEventPropertyValues,
    listEventProperties,
    listEventPropertyValues,
    listCohorts,
    queryInsights
  ],
  triggerGroups: [cohortMembership],
  triggers: [cohortMembersAdded, cohortMembersRemoved],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://mixpanel.com/api/app/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.mixpanelstatus.com/api/v2/status.json'
      }
    })
  }
});
