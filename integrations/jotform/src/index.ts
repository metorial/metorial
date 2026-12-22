import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  cloneFormTool,
  createFormTool,
  createReportTool,
  createSubmissionTool,
  deleteFormTool,
  deleteSubmissionTool,
  getFormTool,
  getSubmissionTool,
  getUserTool,
  listFoldersTool,
  listFormFilesTool,
  listFormsTool,
  listReportsTool,
  listSubmissionsTool,
  manageFormQuestionTool,
  manageWebhooksTool,
  updateFormTool,
  updateSubmissionTool
} from './tools';
import { formSubmissions, submissionCreated } from './triggers/submissions';

export let provider = Slate.create({
  spec,
  tools: [
    listFormsTool,
    getFormTool,
    createFormTool,
    updateFormTool,
    deleteFormTool,
    cloneFormTool,
    listSubmissionsTool,
    getSubmissionTool,
    createSubmissionTool,
    updateSubmissionTool,
    deleteSubmissionTool,
    getUserTool,
    listFoldersTool,
    manageWebhooksTool,
    listReportsTool,
    createReportTool,
    listFormFilesTool,
    manageFormQuestionTool
  ],
  triggerGroups: [formSubmissions],
  triggers: [submissionCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.jotform.com/user',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.jotform.com/api/v2/status.json'
      }
    })
  }
});
