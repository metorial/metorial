import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteLiveSession,
  deleteTranscription,
  getLiveSessionResult,
  getTranscription,
  initiateLiveSession,
  listTranscriptions,
  transcribeAudio,
  uploadAudio
} from './tools';
import { accountEvents, accountTriggers } from './triggers/account-events';

export let provider = Slate.create({
  spec,
  tools: [
    transcribeAudio,
    getTranscription,
    uploadAudio,
    deleteTranscription,
    initiateLiveSession,
    getLiveSessionResult,
    listTranscriptions,
    deleteLiveSession
  ],
  triggerGroups: [accountEvents],
  triggers: accountTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.gladia.io/v2/transcription',
          expectStatus: [401]
        }
      ]
    })
  }
});
