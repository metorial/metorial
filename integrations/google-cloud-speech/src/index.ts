import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  batchTranscribeAudio,
  createRecognizer,
  deleteRecognizer,
  getOperation,
  getRecognizer,
  listRecognizers,
  listVoices,
  synthesizeSpeech,
  transcribeAudio,
  updateRecognizer
} from './tools';
import {
  batchTranscriptionCompleted,
  batchTranscriptionEvents
} from './triggers/batch-transcriptions';

export let provider = Slate.create({
  spec,
  tools: [
    transcribeAudio,
    batchTranscribeAudio,
    getOperation,
    createRecognizer,
    getRecognizer,
    listRecognizers,
    updateRecognizer,
    deleteRecognizer,
    synthesizeSpeech,
    listVoices
  ],
  triggerGroups: [batchTranscriptionEvents],
  triggers: [batchTranscriptionCompleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://speech.googleapis.com/v1/operations',
          expectStatus: [403]
        }
      ]
    })
  }
});
