import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  analyzeImage,
  cancelBatch,
  createBatch,
  createResponse,
  deleteFile,
  downloadFile,
  generateSpeech,
  generateText,
  getBatch,
  getFile,
  getModel,
  listBatches,
  listFiles,
  listModels,
  moderateContent,
  transcribeAudio,
  translateAudio,
  uploadFile
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    generateText,
    transcribeAudio,
    translateAudio,
    generateSpeech,
    analyzeImage,
    moderateContent,
    createResponse,
    listModels,
    getModel,
    uploadFile,
    listFiles,
    getFile,
    downloadFile,
    deleteFile,
    createBatch,
    getBatch,
    listBatches,
    cancelBatch
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.groq.com/openai/v1/models',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://groqstatus.com/api/v2/status.json'
      }
    })
  }
});
