import { Slate } from 'slates';
import { spec } from './spec';
import {
  getFormItems,
  getFormResult,
  getFormResults,
  listForms,
  manageWebhooks
} from './tools';
import { formResultEvents, resultCompleted } from './triggers/results';
export let provider = Slate.create({
  spec,
  tools: [listForms, getFormItems, getFormResults, getFormResult, manageWebhooks],
  triggerGroups: [formResultEvents],
  triggers: [resultCompleted]
});
