import { Slate } from 'slates';
import { spec } from './spec';
import {
  checkQueueStatus,
  generateImage,
  generateSpeech,
  generateVideo,
  getAccount,
  getModelPricing,
  runModel,
  searchModels,
  submitQueueRequest,
  transcribeAudio,
  uploadFile
} from './tools';
import { requestHistory, requestTriggers } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    generateImage,
    generateVideo,
    transcribeAudio,
    generateSpeech,
    searchModels,
    getAccount,
    getModelPricing,
    submitQueueRequest,
    checkQueueStatus,
    uploadFile,
    runModel
  ],
  triggerGroups: [requestHistory],
  triggers: requestTriggers
});
