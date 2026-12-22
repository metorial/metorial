import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addFileToGraph,
  chatCompletion,
  createKnowledgeGraph,
  deleteFile,
  deleteKnowledgeGraph,
  downloadFile,
  downloadOriginalFile,
  getAgentDetails,
  getFile,
  getKnowledgeGraph,
  invokeAgent,
  listAgents,
  listFiles,
  listKnowledgeGraphs,
  listModels,
  queryKnowledgeGraph,
  removeFileFromGraph,
  textCompletion,
  updateKnowledgeGraph,
  uploadFile
} from './tools';
import {
  fileEvents,
  fileProcessingCompleted,
  fileProcessingFailed,
  fileUploaded
} from './triggers/files';

export let provider = Slate.create({
  spec,
  tools: [
    chatCompletion,
    textCompletion,
    createKnowledgeGraph,
    listKnowledgeGraphs,
    getKnowledgeGraph,
    updateKnowledgeGraph,
    deleteKnowledgeGraph,
    queryKnowledgeGraph,
    listFiles,
    getFile,
    deleteFile,
    downloadFile,
    uploadFile,
    downloadOriginalFile,
    addFileToGraph,
    removeFileFromGraph,
    invokeAgent,
    listAgents,
    getAgentDetails,
    listModels
  ],
  triggerGroups: [fileEvents],
  triggers: [fileUploaded, fileProcessingCompleted, fileProcessingFailed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.writer.com/v1/models',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.writer.com/api/v2/status.json'
      }
    })
  }
});
