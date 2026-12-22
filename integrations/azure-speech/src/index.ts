import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createBatchTranscription,
  deleteBatchTranscription,
  enrollSpeakerProfile,
  fastTranscribeAudio,
  getBatchTranscription,
  identifySpeaker,
  listBatchTranscriptions,
  listSpeechModels,
  listVoices,
  manageSpeakerProfile,
  recognizeSpeech,
  synthesizeSpeech,
  verifySpeaker
} from './tools';
import {
  batchTranscriptionEvents,
  batchTranscriptionFinished
} from './triggers/batch-transcriptions';
export let provider = Slate.create({
  spec,
  triggerGroups: [batchTranscriptionEvents],
  triggers: [batchTranscriptionFinished],
  tools: [
    synthesizeSpeech,
    fastTranscribeAudio,
    listVoices,
    recognizeSpeech,
    createBatchTranscription,
    getBatchTranscription,
    listBatchTranscriptions,
    deleteBatchTranscription,
    listSpeechModels,
    manageSpeakerProfile,
    enrollSpeakerProfile,
    verifySpeaker,
    identifySpeaker
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
          expectStatus: [200],
          bodyIncludes: 'token_endpoint'
        }
      ]
    })
  }
});
