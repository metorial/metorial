import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  archiveSubmission,
  archiveTemplate,
  cloneTemplate,
  createSubmission,
  createSubmissionFromPdf,
  createTemplate,
  downloadSubmissionDocuments,
  getSubmission,
  getSubmitter,
  getTemplate,
  listSubmissions,
  listSubmitters,
  listTemplates,
  mergeTemplates,
  updateSubmission,
  updateSubmitter,
  updateTemplate
} from './tools';
import { docusealEvents, docusealTriggers } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    listTemplates,
    getTemplate,
    createTemplate,
    updateTemplate,
    cloneTemplate,
    mergeTemplates,
    archiveTemplate,
    createSubmission,
    createSubmissionFromPdf,
    listSubmissions,
    downloadSubmissionDocuments,
    getSubmission,
    archiveSubmission,
    listSubmitters,
    getSubmitter,
    updateSubmission,
    updateSubmitter
  ],
  triggerGroups: [docusealEvents],
  triggers: docusealTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.docuseal.com/templates',
          expectStatus: [401]
        }
      ]
    })
  }
});
