import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelJob,
  getFlakyTests,
  getInsights,
  getJob,
  getPipeline,
  getProject,
  getUser,
  getWorkflow,
  listPipelines,
  manageContextEnvVars,
  manageContexts,
  manageProjectEnvVars,
  manageSchedules,
  manageWebhooks,
  manageWorkflow,
  triggerPipeline,
  triggerPipelineRun
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    triggerPipelineRun,
    triggerPipeline,
    getPipeline,
    listPipelines,
    getWorkflow,
    manageWorkflow,
    getJob,
    cancelJob,
    getProject,
    manageProjectEnvVars,
    manageContexts,
    manageContextEnvVars,
    getInsights,
    getFlakyTests,
    manageSchedules,
    manageWebhooks,
    getUser
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://circleci.com/api/v2/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.circleci.com/api/v2/status.json'
      }
    })
  }
});
