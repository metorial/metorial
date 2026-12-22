import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  addVectorStoreFile,
  cancelBatch,
  cancelFineTuningJob,
  createBatch,
  createEmbeddings,
  createFineTuningJob,
  createResponse,
  createVectorStore,
  deleteFile,
  deleteResponse,
  deleteVectorStore,
  generateImage,
  generateText,
  getBatch,
  getFile,
  getFileContent,
  getFineTuningJob,
  getResponse,
  getVectorStore,
  getVectorStoreFile,
  getVectorStoreFileContent,
  listFiles,
  listModels,
  listResponseInputItems,
  listVectorStoreFiles,
  listVectorStores,
  moderateContent,
  removeVectorStoreFile,
  searchVectorStore,
  synthesizeSpeech,
  transcribeAudio,
  translateAudio,
  updateVectorStore,
  uploadFile
} from './tools';
import { openAIJobTriggers, openAIProjectEvents } from './triggers/project-events';

export let provider = Slate.create({
  spec,
  tools: [
    generateText,
    createResponse,
    getResponse,
    deleteResponse,
    listResponseInputItems,
    generateImage,
    createEmbeddings,
    moderateContent,
    listModels,
    createFineTuningJob,
    getFineTuningJob,
    cancelFineTuningJob,
    uploadFile,
    listFiles,
    getFile,
    getFileContent,
    deleteFile,
    createVectorStore,
    listVectorStores,
    getVectorStore,
    updateVectorStore,
    searchVectorStore,
    deleteVectorStore,
    addVectorStoreFile,
    listVectorStoreFiles,
    getVectorStoreFile,
    getVectorStoreFileContent,
    removeVectorStoreFile,
    createBatch,
    getBatch,
    cancelBatch,
    synthesizeSpeech,
    transcribeAudio,
    translateAudio
  ],
  triggerGroups: [openAIProjectEvents],
  triggers: openAIJobTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.openai.com/v1/models',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.openai.com/api/v2/status.json'
      }
    })
  }
});
