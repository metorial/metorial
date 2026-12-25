import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  archiveIssueTool,
  createCommentTool,
  createCycleTool,
  createDocumentTool,
  createIssueTool,
  createLabelTool,
  createProjectTool,
  deleteCommentTool,
  deleteIssueTool,
  getIssueTool,
  getProjectTool,
  getTeamTool,
  getViewerTool,
  getWorkspaceBootstrapTool,
  linkAttachmentTool,
  listAttachmentsTool,
  listCommentsTool,
  listCyclesTool,
  listDocumentsTool,
  listIssueChangesTool,
  listIssuesTool,
  listLabelsTool,
  listProjectsTool,
  listTeamsTool,
  listUsersTool,
  listWorkflowStatesTool,
  restoreIssueTool,
  searchIssuesTool,
  unarchiveIssueTool,
  updateCommentTool,
  updateCycleTool,
  updateDocumentTool,
  updateIssuesTool,
  updateIssueTool,
  updateLabelTool,
  updateProjectTool
} from './tools';
import { linearEvents, linearTriggers } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    createIssueTool,
    updateIssueTool,
    updateIssuesTool,
    getIssueTool,
    listIssuesTool,
    listIssueChangesTool,
    archiveIssueTool,
    unarchiveIssueTool,
    deleteIssueTool,
    restoreIssueTool,
    searchIssuesTool,
    createProjectTool,
    updateProjectTool,
    listProjectsTool,
    getProjectTool,
    listCommentsTool,
    createCommentTool,
    updateCommentTool,
    deleteCommentTool,
    linkAttachmentTool,
    listAttachmentsTool,
    createCycleTool,
    updateCycleTool,
    listCyclesTool,
    listTeamsTool,
    getTeamTool,
    createLabelTool,
    updateLabelTool,
    listLabelsTool,
    createDocumentTool,
    updateDocumentTool,
    listDocumentsTool,
    getViewerTool,
    getWorkspaceBootstrapTool,
    listUsersTool,
    listWorkflowStatesTool
  ],
  triggerGroups: [linearEvents],
  triggers: linearTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.linear.app/',
          expectStatus: [200],
          bodyIncludes: 'Hello from the Linear GraphQL API'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.linear.app/graphql',
          expectStatus: [401],
          method: 'POST',
          body: '{"query":"{ viewer { id } }"}'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://linearstatus.com/api/v2/status.json'
      }
    })
  }
});
