import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  composeMusic,
  createDialogue,
  createDubbing,
  createForcedAlignment,
  deleteDubbing,
  deleteVoice,
  editVoiceSettings,
  generateSoundEffect,
  getAccount,
  getDubbing,
  getHistoryAudio,
  getVoice,
  isolateAudio,
  listHistory,
  listModels,
  listVoices,
  speechToText,
  textToSpeech,
  voiceChanger
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    textToSpeech,
    speechToText,
    listVoices,
    getVoice,
    deleteVoice,
    editVoiceSettings,
    voiceChanger,
    createDialogue,
    generateSoundEffect,
    composeMusic,
    createDubbing,
    getDubbing,
    deleteDubbing,
    isolateAudio,
    createForcedAlignment,
    listModels,
    listHistory,
    getHistoryAudio,
    getAccount
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.elevenlabs.io/v1/user',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.elevenlabs.io/api/v2/status.json'
      }
    })
  }
});
