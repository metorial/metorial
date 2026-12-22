import { Slate } from 'slates';
import { spec } from './spec';
import {
  downloadDocument,
  getCurrentUser,
  getExtractedData,
  listExtractors,
  listFolders,
  uploadDocument
} from './tools';
import {
  agentRunFinished,
  agentRuns,
  documentExtracted,
  extractedDocuments
} from './triggers/events';
export let provider = Slate.create({
  spec,
  tools: [
    listExtractors,
    listFolders,
    uploadDocument,
    getExtractedData,
    getCurrentUser,
    downloadDocument
  ],
  triggerGroups: [agentRuns, extractedDocuments],
  triggers: [agentRunFinished, documentExtracted]
});
