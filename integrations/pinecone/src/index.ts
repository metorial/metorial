import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  chatWithAssistantTool,
  configureIndexTool,
  createIndexTool,
  createIntegratedIndexTool,
  deleteVectorsTool,
  describeIndexStatsTool,
  fetchVectorsByMetadataTool,
  fetchVectorsTool,
  generateEmbeddingsTool,
  getAssistantContextTool,
  listIndexesTool,
  listVectorIdsTool,
  manageAssistantFilesTool,
  manageAssistantTool,
  manageNamespacesTool,
  queryVectorsTool,
  rerankTool,
  searchRecordsTool,
  updateVectorTool,
  upsertTextRecordsTool,
  upsertVectorsTool
} from './tools';
import {
  assistantFileOperationCompleted,
  assistantFileOperationFailed,
  assistantFileOperations
} from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listIndexesTool,
    createIndexTool,
    createIntegratedIndexTool,
    configureIndexTool,
    manageNamespacesTool,
    upsertVectorsTool,
    upsertTextRecordsTool,
    queryVectorsTool,
    searchRecordsTool,
    fetchVectorsTool,
    fetchVectorsByMetadataTool,
    updateVectorTool,
    deleteVectorsTool,
    describeIndexStatsTool,
    listVectorIdsTool,
    generateEmbeddingsTool,
    rerankTool,
    chatWithAssistantTool,
    getAssistantContextTool,
    manageAssistantFilesTool,
    manageAssistantTool
  ],
  triggerGroups: [assistantFileOperations],
  triggers: [assistantFileOperationCompleted, assistantFileOperationFailed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.pinecone.io/indexes',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.pinecone.io/api/v2/status.json'
      }
    })
  }
});
