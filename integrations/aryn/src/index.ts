import { Slate } from 'slates';
import { spec } from './spec';
import {
  addDocument,
  createDocset,
  deleteDocset,
  deleteDocument,
  deleteProperties,
  downloadDocument,
  executeQueryPlan,
  extractProperties,
  generateQueryPlan,
  getDocset,
  getDocument,
  listDocsets,
  listDocuments,
  parseDocument,
  runQuery,
  searchDocuments,
  suggestProperties,
  updateDocset,
  updateDocumentProperties
} from './tools';
import {
  addDocumentTaskFeed,
  partitionTaskFeed
} from './triggers/async-task-events-trigger-group';
import {
  docsetCreated,
  docsetEvents,
  documentAdded,
  documentEvents
} from './triggers/storage-events-trigger-group';

export let provider = Slate.create({
  spec,
  tools: [
    addDocument,
    downloadDocument,
    executeQueryPlan,
    parseDocument,
    listDocsets,
    getDocset,
    createDocset,
    updateDocset,
    deleteDocset,
    listDocuments,
    getDocument,
    deleteDocument,
    updateDocumentProperties,
    searchDocuments,
    extractProperties,
    deleteProperties,
    suggestProperties,
    runQuery,
    generateQueryPlan
  ],
  triggerGroups: [
    docsetEvents,
    documentEvents,
    partitionTaskFeed.group,
    addDocumentTaskFeed.group
  ],
  triggers: [
    docsetCreated,
    documentAdded,
    partitionTaskFeed.trigger,
    addDocumentTaskFeed.trigger
  ]
});
