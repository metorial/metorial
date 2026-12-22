import { Slate } from 'slates';
import { spec } from './spec';
import {
  chatCompletion,
  generateEmbeddings,
  generateImage,
  generateVideo,
  getCurrentUser,
  getTranscriptionResult,
  getVideoResult,
  listModels,
  moderateContent,
  speechToText,
  textToSpeech
} from './tools';
import {
  asyncEvents,
  audioFinished,
  batchEvents,
  batchFinished,
  imageFinished,
  responseFinished,
  transcriptionFinished,
  videoFinished
} from './triggers/async-events-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    chatCompletion,
    generateImage,
    textToSpeech,
    speechToText,
    generateEmbeddings,
    moderateContent,
    generateVideo,
    listModels,
    getCurrentUser,
    getTranscriptionResult,
    getVideoResult
  ],
  triggerGroups: [batchEvents, asyncEvents],
  triggers: [
    batchFinished,
    videoFinished,
    imageFinished,
    audioFinished,
    transcriptionFinished,
    responseFinished
  ]
});
