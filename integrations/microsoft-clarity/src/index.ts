import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import { getDashboardInsights, listSessionRecordings, queryAnalyticsDashboard } from './tools';
export let provider = Slate.create({
  spec,
  tools: [getDashboardInsights, listSessionRecordings, queryAnalyticsDashboard],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.clarity.ms/export-data/api/v1/project-live-insights',
          expectStatus: [401]
        }
      ]
    })
  }
});
