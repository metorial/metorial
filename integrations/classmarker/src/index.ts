import { Slate } from 'slates';
import { spec } from './spec';
import {
  createOrUpdateQuestion,
  downloadCertificate,
  getExamResults,
  getQuestions,
  listCategories,
  listGroupsAndLinks,
  manageAccessList,
  manageCategory
} from './tools';
import { resultEvents, resultTriggers } from './triggers/result-events';

export let provider = Slate.create({
  spec,
  tools: [
    listGroupsAndLinks,
    getExamResults,
    downloadCertificate,
    listCategories,
    manageCategory,
    getQuestions,
    createOrUpdateQuestion,
    manageAccessList
  ],
  triggerGroups: [resultEvents],
  triggers: resultTriggers
});
