import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addNoteTool,
  createOpportunityTool,
  downloadFileTool,
  getOpportunityActivityTool,
  getOpportunityTool,
  getPipelineMetadataTool,
  getResourceTool,
  listOpportunitiesTool,
  listPostingsTool,
  listResourcesTool,
  listUsersTool,
  manageInterviewTool,
  managePostingTool,
  manageRequisitionTool,
  manageUserTool,
  updateContactTool,
  updateOpportunityTool
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    getResourceTool,
    listResourcesTool,
    downloadFileTool,
    listOpportunitiesTool,
    getOpportunityTool,
    createOpportunityTool,
    updateOpportunityTool,
    listPostingsTool,
    managePostingTool,
    manageInterviewTool,
    addNoteTool,
    manageUserTool,
    listUsersTool,
    getPipelineMetadataTool,
    getOpportunityActivityTool,
    manageRequisitionTool,
    updateContactTool
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.lever.co/v0/postings/leverdemo',
          expectStatus: [200]
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.lever.co/v1/postings',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.lever.co/api/v2/status.json'
      }
    })
  }
});
