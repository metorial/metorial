import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelEmbedJobTool,
  chatTool,
  createDatasetTool,
  createEmbedJobTool,
  deleteDatasetTool,
  detokenizeTool,
  embedTool,
  getDatasetTool,
  getDatasetUsageTool,
  getEmbedJobTool,
  getModelTool,
  listDatasetsTool,
  listEmbedJobsTool,
  listModelsTool,
  rerankTool,
  tokenizeTool,
  transcribeAudioTool
} from './tools';
import { accountEmbedJobs, anyEmbedJobFinished } from './triggers/account-embed-jobs';

export let provider = Slate.create({
  spec,
  tools: [
    chatTool,
    embedTool,
    rerankTool,
    tokenizeTool,
    detokenizeTool,
    listModelsTool,
    getModelTool,
    createDatasetTool,
    listDatasetsTool,
    getDatasetUsageTool,
    getDatasetTool,
    deleteDatasetTool,
    createEmbedJobTool,
    listEmbedJobsTool,
    getEmbedJobTool,
    cancelEmbedJobTool,
    transcribeAudioTool
  ],
  triggerGroups: [accountEmbedJobs],
  triggers: [anyEmbedJobFinished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.cohere.com/v1/models',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.cohere.com/api/v2/status.json'
      }
    })
  }
});
