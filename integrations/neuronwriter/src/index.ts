import { Slate } from 'slates';
import { spec } from './spec';
import {
  createQuery,
  evaluateContent,
  exportContent,
  getContent,
  getRecommendations,
  importContent,
  listProjects,
  listQueries
} from './tools';
import { contentRevisionSaved, contentRevisions } from './triggers/content-revisions';
import { queryCreated, queryEvents, queryReady } from './triggers/query-events';

export let provider = Slate.create({
  spec,
  tools: [
    listProjects,
    createQuery,
    listQueries,
    getRecommendations,
    getContent,
    exportContent,
    importContent,
    evaluateContent
  ],
  triggerGroups: [queryEvents, contentRevisions],
  triggers: [queryCreated, queryReady, contentRevisionSaved]
});
