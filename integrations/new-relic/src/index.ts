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
  triggers: [],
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
