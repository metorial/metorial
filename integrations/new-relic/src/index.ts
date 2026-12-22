import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createChangeTrackingMarker,
  ingestData,
  listAlertIssues,
  manageAlertCondition,
  manageAlertPolicy,
  manageDashboard,
  manageEntityTags,
  manageSyntheticMonitor,
  runNrqlQuery,
  searchEntities
} from './tools';
import { issueActivated, issueClosed, issueEvents } from './triggers/issue-events';
export let provider = Slate.create({
  spec,
  tools: [
    runNrqlQuery,
    searchEntities,
    manageAlertPolicy,
    listAlertIssues,
    manageAlertCondition,
    manageDashboard,
    manageSyntheticMonitor,
    createChangeTrackingMarker,
    manageEntityTags,
    ingestData
  ],
  triggerGroups: [issueEvents],
  triggers: [issueActivated, issueClosed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.newrelic.com/graphql',
          expectStatus: [401],
          method: 'POST',
          body: '{"query":"{ actor { user { id } } }"}'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.newrelic.com/api/v2/status.json'
      }
    })
  }
});
