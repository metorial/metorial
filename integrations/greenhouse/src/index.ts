import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addCandidateNoteTool,
  advanceApplicationTool,
  createCandidateTool,
  createJobTool,
  downloadApplicationAttachmentTool,
  getApplicationTool,
  getCandidateTool,
  getCurrentContextTool,
  getFileUrl,
  getJobTool,
  getUserTool,
  listApplicationAttachmentsTool,
  listApplicationsTool,
  listCandidatesTool,
  listDepartmentsTool,
  listJobsTool,
  listOffersTool,
  listOfficesTool,
  listRejectionReasonsTool,
  listScheduledInterviewsTool,
  listUsersTool,
  manageCandidateTagsTool,
  rejectApplicationTool,
  updateCandidateTool
} from './tools';
import { interviewEvents, interviewScheduledOrUpdated } from './triggers/interviews';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentContextTool,
    listRejectionReasonsTool,
    listApplicationAttachmentsTool,
    downloadApplicationAttachmentTool,
    getFileUrl,
    listCandidatesTool,
    getCandidateTool,
    createCandidateTool,
    updateCandidateTool,
    listApplicationsTool,
    getApplicationTool,
    advanceApplicationTool,
    rejectApplicationTool,
    listJobsTool,
    getJobTool,
    createJobTool,
    listOffersTool,
    listUsersTool,
    getUserTool,
    listDepartmentsTool,
    listOfficesTool,
    listScheduledInterviewsTool,
    addCandidateNoteTool,
    manageCandidateTagsTool
  ],
  triggerGroups: [interviewEvents],
  triggers: [interviewScheduledOrUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://boards-api.greenhouse.io/v1/boards/greenhouse/jobs',
          expectStatus: [200],
          bodyIncludes: '"jobs"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://harvest.greenhouse.io/v1/candidates',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.greenhouse.io/api/v2/status.json'
      }
    })
  }
});
