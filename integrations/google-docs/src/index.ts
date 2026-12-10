import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createDocument,
  createDocumentMarkdown,
  editDocument,
  getDocument,
  listDocuments,
  manageNamedRanges,
  mergeTemplate,
  updateDocumentMarkdown
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    createDocument,
    createDocumentMarkdown,
    getDocument,
    editDocument,
    mergeTemplate,
    listDocuments,
    manageNamedRanges,
    updateDocumentMarkdown
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://docs.googleapis.com/v1/documents/test',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Docs']
      }
    })
  }
});
