import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelRunTool,
  getAccountTool,
  getEnvironmentTool,
  getJobTool,
  getProjectTool,
  getRunArtifactTool,
  getRunFailureDetailsTool,
  getRunTool,
  getWebhookTool,
  listAccountsTool,
  listEnvironmentsTool,
  listJobsTool,
  listProjectsTool,
  listRunArtifactsTool,
  listRunsTool,
  listUsersTool,
  listWebhookEventsTool,
  listWebhooksTool,
  manageWebhookTool,
  retryFailedJobTool,
  retryRunTool,
  testWebhookTool,
  triggerJobRunTool
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    listAccountsTool,
    getAccountTool,
    listProjectsTool,
    getProjectTool,
    listEnvironmentsTool,
    getEnvironmentTool,
    listJobsTool,
    getJobTool,
    triggerJobRunTool,
    retryFailedJobTool,
    listRunsTool,
    getRunTool,
    cancelRunTool,
    getRunFailureDetailsTool,
    retryRunTool,
    listRunArtifactsTool,
    getRunArtifactTool,
    listUsersTool,
    listWebhooksTool,
    getWebhookTool,
    listWebhookEventsTool,
    testWebhookTool,
    manageWebhookTool
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://cloud.getdbt.com/api/v2/accounts/',
          expectStatus: [403]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.getdbt.com/api/v2/status.json'
      }
    })
  }
});
