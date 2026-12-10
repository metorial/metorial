import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createChatCompletion,
  createSpeechUnderstanding,
  createStreamingToken,
  deleteTranscript,
  getRedactedAudio,
  getSubtitles,
  getTranscript,
  getTranscriptText,
  listTranscripts,
  searchTranscript,
  submitTranscription,
  uploadMediaFile
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    uploadMediaFile,
    submitTranscription,
    getTranscript,
    listTranscripts,
    deleteTranscript,
    getTranscriptText,
    getSubtitles,
    searchTranscript,
    getRedactedAudio,
    createChatCompletion,
    createSpeechUnderstanding,
    createStreamingToken
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.assemblyai.com/v2/transcript',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.assemblyai.com/api/v2/status.json'
      }
    })
  }
});
