import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createDocument,
  createDocumentFromTemplate,
  createTemplate,
  deleteDocument,
  deleteTemplate,
  getCompletedPdf,
  getCurrentUser,
  getDocument,
  getTemplate,
  sendDocument,
  sendReminder,
  updateDocumentRecipients,
  updateTemplate
} from './tools';
import { accountDocuments, accountDocumentTriggers } from './triggers/account-documents';

export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    createDocument,
    createDocumentFromTemplate,
    getDocument,
    sendDocument,
    sendReminder,
    deleteDocument,
    getCompletedPdf,
    updateDocumentRecipients,
    getTemplate,
    createTemplate,
    updateTemplate,
    deleteTemplate
  ],
  triggerGroups: [accountDocuments],
  triggers: accountDocumentTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.signwell.com/api/v1/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.signwell.com/api/v2/status.json'
      }
    })
  }
});
