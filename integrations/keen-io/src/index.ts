import { Slate } from 'slates';
import { spec } from './spec';
import {
  deleteEvents,
  extractEvents,
  funnelAnalysis,
  getProjectInfo,
  inspectSchema,
  manageAccessKeys,
  manageCachedDatasets,
  manageSavedQueries,
  recordEvents,
  runMultiAnalysis,
  runQuery
} from './tools';
import { collectionEvents, eventRecorded } from './triggers/collection-events-trigger-group';

export let provider = Slate.create({
  spec,
  tools: [
    recordEvents,
    runQuery,
    runMultiAnalysis,
    funnelAnalysis,
    extractEvents,
    manageSavedQueries,
    manageAccessKeys,
    manageCachedDatasets,
    inspectSchema,
    deleteEvents,
    getProjectInfo
  ].map(tool => tool.build()),
  triggerGroups: [collectionEvents],
  triggers: [eventRecorded]
});
