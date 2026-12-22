import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addCommentTool,
  createCustomerRequestTool,
  createIssueTool,
  deleteIssueTool,
  getCurrentUserTool,
  getCustomerRequestTool,
  getIssueTool,
  getSlaInformationTool,
  listCustomerRequestsTool,
  listProjectsTool,
  listRequestTypesTool,
  listServiceDesksTool,
  manageApprovalTool,
  manageCustomerTool,
  manageOrganizationTool,
  manageQueueTool,
  searchIssuesTool,
  searchKnowledgeBaseTool,
  searchUsersTool,
  updateIssueTool
} from './tools';
import { requestCreated, requestEvents, requestUpdated } from './triggers/requests';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUserTool,
    getCustomerRequestTool,
    listCustomerRequestsTool,
    searchIssuesTool,
    getIssueTool,
    createIssueTool,
    updateIssueTool,
    deleteIssueTool,
    addCommentTool,
    createCustomerRequestTool,
    listServiceDesksTool,
    listRequestTypesTool,
    manageQueueTool,
    manageApprovalTool,
    getSlaInformationTool,
    manageOrganizationTool,
    manageCustomerTool,
    searchKnowledgeBaseTool,
    listProjectsTool,
    searchUsersTool
  ],
  triggerGroups: [requestEvents],
  triggers: [requestCreated, requestUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.atlassian.com/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://jira-service-management.status.atlassian.com/api/v2/status.json'
      }
    })
  }
});
