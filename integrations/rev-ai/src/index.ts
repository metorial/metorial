import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  analyzeSentiment,
  deleteJob,
  downloadCaptions,
  extractTopics,
  getAccount,
  getCaptions,
  getTranscript,
  getTranscriptionJob,
  identifyLanguage,
  listJobs,
  listTranscriptionJobs,
  manageCustomVocabulary,
  submitTranscriptionJob
} from './tools';
import { jobTriggerGroups, jobTriggers } from './triggers/job-events';

export let provider = Slate.create({
  spec,
  tools: [
    submitTranscriptionJob,
    getTranscriptionJob,
    getTranscript,
    listTranscriptionJobs,
    listJobs,
    deleteJob,
    downloadCaptions,
    analyzeSentiment,
    extractTopics,
    identifyLanguage,
    manageCustomVocabulary,
    getCaptions,
    getAccount
  ],
  triggerGroups: jobTriggerGroups,
  triggers: jobTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.rev.ai/speechtotext/v1/account',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.rev.ai/api/v2/status.json'
      }
    })
  }
});
