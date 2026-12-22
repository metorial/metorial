import { Slate } from 'slates';
import { spec } from './spec';
import {
  createTemplate,
  deleteDocument,
  deleteTemplate,
  downloadDocument,
  downloadTemplate,
  generateDocument,
  getDocument,
  getTemplate,
  listDocuments,
  listTemplates,
  updateDocument,
  updateTemplate
} from './tools';
import { documentEvents, documentGenerated } from './triggers/creation';

export let provider = Slate.create({
  spec,
  tools: [
    createTemplate,
    generateDocument,
    downloadDocument,
    downloadTemplate,
    listTemplates,
    getTemplate,
    updateTemplate,
    deleteTemplate,
    listDocuments,
    getDocument,
    updateDocument,
    deleteDocument
  ],
  triggerGroups: [documentEvents],
  triggers: [documentGenerated]
});
