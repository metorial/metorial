import { Slate } from 'slates';
import { spec } from './spec';
import {
  bulkOperationsTool,
  clusterHealthTool,
  deleteDocumentTool,
  esqlQueryTool,
  getDocumentTool,
  graphExploreTool,
  indexDocumentTool,
  listIndicesTool,
  manageAliasTool,
  manageAsyncSearchTool,
  manageIndexTemplateTool,
  manageIndexTool,
  managePipelineTool,
  manageSecurityTool,
  manageSnapshotTool,
  manageWatchTool,
  reindexTool,
  runInferenceTool,
  searchDocumentsTool,
  updateDocumentTool
} from './tools';
import { snapshotAttemptRecorded, snapshotPolicy } from './triggers/snapshot-policy';

export let provider = Slate.create({
  spec,
  tools: [
    indexDocumentTool,
    getDocumentTool,
    updateDocumentTool,
    deleteDocumentTool,
    bulkOperationsTool,
    searchDocumentsTool,
    esqlQueryTool,
    manageIndexTool,
    manageIndexTemplateTool,
    listIndicesTool,
    manageAliasTool,
    manageAsyncSearchTool,
    clusterHealthTool,
    managePipelineTool,
    runInferenceTool,
    manageSnapshotTool,
    manageSecurityTool,
    manageWatchTool,
    reindexTool,
    graphExploreTool
  ],
  triggerGroups: [snapshotPolicy],
  triggers: [snapshotAttemptRecorded]
});
