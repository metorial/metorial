import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createApplicationTool,
  createCandidateTool,
  createJobTool,
  downloadFile,
  getCandidateTool,
  getCurrentApiKey,
  getFileUrl,
  listApplicationsTool,
  listJobsTool,
  listOrganizationTool,
  manageInterviewScheduleTool,
  manageOfferTool,
  setCustomField,
  updateApplicationTool,
  updateCandidateTool,
  updateJob
} from './tools';
import { applicationCreated, applicationEvents } from './triggers/application-events';
export let provider = Slate.create({
  spec,
  tools: [
    createCandidateTool,
    getCandidateTool,
    updateCandidateTool,
    createApplicationTool,
    updateApplicationTool,
    listApplicationsTool,
    listJobsTool,
    createJobTool,
    updateJob,
    manageOfferTool,
    manageInterviewScheduleTool,
    listOrganizationTool,
    setCustomField,
    getCurrentApiKey,
    downloadFile,
    getFileUrl
  ],
  triggerGroups: [applicationEvents],
  triggers: [applicationCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.ashbyhq.com/apiKey.info',
          expectStatus: [401],
          method: 'POST'
        }
      ]
    })
  }
});
