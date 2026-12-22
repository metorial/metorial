import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  downloadBulkReport,
  listBulkReports,
  listReportTypes,
  manageGroupItems,
  manageGroups,
  manageReportingJobs,
  queryAnalytics
} from './tools';
import { bulkReportAvailable, reportEvents } from './triggers/reports';
export let provider = Slate.create({
  spec,
  tools: [
    queryAnalytics,
    manageGroups,
    manageGroupItems,
    manageReportingJobs,
    listBulkReports,
    listReportTypes,
    downloadBulkReport
  ],
  triggerGroups: [reportEvents],
  triggers: [bulkReportAvailable],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://youtubeanalytics.googleapis.com/v2/reports',
          expectStatus: [401]
        }
      ]
    })
  }
});
