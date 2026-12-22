import { Slate } from 'slates';
import { spec } from './spec';
import { getFormTool, listFormsTool, listSubmissionsTool } from './tools';
import { responseCreated, responses } from './triggers/responses';
export let provider = Slate.create({
  spec,
  tools: [listFormsTool, getFormTool, listSubmissionsTool],
  triggerGroups: [responses],
  triggers: [responseCreated]
});
