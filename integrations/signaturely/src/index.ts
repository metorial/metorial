import { Slate } from 'slates';
import { spec } from './spec';
import {
  createSignatureRequest,
  downloadDocument,
  getCurrentUser,
  getDocumentDetails,
  listDocuments,
  listTemplates,
  sendReminders
} from './tools';
import { anyDocumentCompleted, completedDocuments } from './triggers/completed-documents';
export let provider = Slate.create({
  spec,
  tools: [
    createSignatureRequest,
    listDocuments,
    listTemplates,
    getDocumentDetails,
    getCurrentUser,
    downloadDocument,
    sendReminders
  ],
  triggerGroups: [completedDocuments],
  triggers: [anyDocumentCompleted]
});
