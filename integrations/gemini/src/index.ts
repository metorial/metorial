import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  countTokens,
  createCachedContent,
  deleteCachedContent,
  deleteFile,
  generateEmbeddings,
  generateImage,
  generateText,
  generateVideo,
  getCachedContent,
  getFile,
  getModel,
  getVideoOperation,
  listCachedContents,
  listFiles,
  listModels,
  updateCachedContent,
  uploadFile
} from './tools';
import { geminiJobTriggers, geminiProjectEvents } from './triggers/project-events';

export let provider = Slate.create({
  spec,
  tools: [
    generateText,
    generateEmbeddings,
    generateImage,
    generateVideo,
    getVideoOperation,
    listModels,
    getModel,
    countTokens,
    uploadFile,
    listFiles,
    getFile,
    deleteFile,
    createCachedContent,
    listCachedContents,
    getCachedContent,
    updateCachedContent,
    deleteCachedContent
  ],
  triggerGroups: [geminiProjectEvents],
  triggers: geminiJobTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://generativelanguage.googleapis.com/v1beta/models',
          expectStatus: [403]
        }
      ]
    })
  }
});
