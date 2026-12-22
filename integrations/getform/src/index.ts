import { Slate } from 'slates';
import { spec } from './spec';
import { getSubmissions, submitForm } from './tools';
import { formSubmitted, submissions } from './triggers/submissions';

export let provider = Slate.create({
  spec,
  tools: [submitForm, getSubmissions],
  triggerGroups: [submissions],
  triggers: [formSubmitted]
});
