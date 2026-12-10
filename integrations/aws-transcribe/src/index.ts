import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteCallAnalyticsJob,
  deleteMedicalTranscriptionJob,
  deleteTranscriptionJob,
  getCallAnalyticsJob,
  getMedicalTranscriptionJob,
  getTranscriptionJob,
  listCallAnalyticsJobs,
  listLanguageModels,
  listMedicalTranscriptionJobs,
  listTranscriptionJobs,
  manageCallAnalyticsCategory,
  manageMedicalVocabulary,
  manageVocabulary,
  manageVocabularyFilter,
  startCallAnalyticsJob,
  startMedicalTranscriptionJob,
  startTranscriptionJob
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    startTranscriptionJob.build(),
    getTranscriptionJob.build(),
    listTranscriptionJobs.build(),
    deleteTranscriptionJob.build(),
    startCallAnalyticsJob.build(),
    getCallAnalyticsJob.build(),
    listCallAnalyticsJobs.build(),
    deleteCallAnalyticsJob.build(),
    startMedicalTranscriptionJob.build(),
    getMedicalTranscriptionJob.build(),
    listMedicalTranscriptionJobs.build(),
    deleteMedicalTranscriptionJob.build(),
    manageCallAnalyticsCategory.build(),
    manageVocabulary.build(),
    manageVocabularyFilter.build(),
    manageMedicalVocabulary.build(),
    listLanguageModels.build()
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://transcribe.us-east-1.amazonaws.com/',
          expectStatus: [404],
          bodyIncludes: 'UnknownOperationException'
        }
      ]
    })
  }
});
