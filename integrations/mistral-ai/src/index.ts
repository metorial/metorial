import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  agentCompletionTool,
  cancelBatchJobTool,
  cancelFineTuningJobTool,
  chatCompletionTool,
  codeCompletionTool,
  createBatchJobTool,
  createEmbeddingsTool,
  createFineTuningJobTool,
  deleteFileTool,
  deleteModelTool,
  downloadFileTool,
  extractDocumentTool,
  generateSpeechTool,
  getBatchJobTool,
  getFileTool,
  getFineTuningJobTool,
  getModelTool,
  listBatchJobsTool,
  listFilesTool,
  listFineTuningJobsTool,
  listModelsTool,
  listVoicesTool,
  moderateContentTool,
  transcribeAudioTool,
  uploadFileTool
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    chatCompletionTool,
    createEmbeddingsTool,
    moderateContentTool,
    extractDocumentTool,
    listModelsTool,
    getModelTool,
    uploadFileTool,
    listFilesTool,
    getFileTool,
    downloadFileTool,
    deleteFileTool,
    transcribeAudioTool,
    generateSpeechTool,
    listVoicesTool,
    createFineTuningJobTool,
    getFineTuningJobTool,
    listFineTuningJobsTool,
    cancelFineTuningJobTool,
    codeCompletionTool,
    agentCompletionTool,
    createBatchJobTool,
    getBatchJobTool,
    listBatchJobsTool,
    cancelBatchJobTool,
    deleteModelTool
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.mistral.ai/v1/models',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.mistral.ai/api/v2/status.json'
      }
    })
  }
});
