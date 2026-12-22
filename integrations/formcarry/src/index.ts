import { Slate } from 'slates';
import { spec } from './spec';
import { createForm, deleteForm, listSubmissions, submitForm } from './tools';
import { submissionCreated, submissions } from './triggers/submissions';

export let provider = Slate.create({
  spec,
  tools: [createForm.build(), deleteForm.build(), listSubmissions.build(), submitForm.build()],
  triggerGroups: [submissions],
  triggers: [submissionCreated]
});
