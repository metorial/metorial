import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createNotificationTool,
  createPolicySetTool,
  createProjectTool,
  createRunTool,
  createRunTriggerTool,
  createTeamTool,
  createVariableSetTool,
  createVariableTool,
  createWorkspaceTool,
  deleteNotificationTool,
  deletePolicySetTool,
  deleteProjectTool,
  deleteRunTriggerTool,
  deleteTeamTool,
  deleteVariableSetTool,
  deleteVariableTool,
  deleteWorkspaceTool,
  getCurrentStateTool,
  getOrganizationTool,
  getRunTool,
  getWorkspaceTool,
  listNotificationsTool,
  listPolicySetsTool,
  listProjectsTool,
  listRunsTool,
  listRunTriggersTool,
  listStateVersionsTool,
  listTeamsTool,
  listVariableSetsTool,
  listVariablesTool,
  listWorkspacesTool,
  lockWorkspaceTool,
  manageRunTool,
  manageTeamMembersTool,
  setTeamWorkspaceAccessTool,
  updateProjectTool,
  updateVariableTool,
  updateWorkspaceTool
} from './tools';
import {
  deleteTeamWorkspaceAccessTool,
  getCurrentUserTool,
  listOrganizationsTool,
  listTeamWorkspaceAccessTool
} from './tools/discovery';
import { runCompleted, runTerminated, workspaceRuns } from './triggers/workspace-runs';
export let provider = Slate.create({
  spec,
  triggerGroups: [workspaceRuns],
  tools: [
    getCurrentUserTool,
    listOrganizationsTool,
    listTeamWorkspaceAccessTool,
    deleteTeamWorkspaceAccessTool,
    listWorkspacesTool,
    getWorkspaceTool,
    createWorkspaceTool,
    updateWorkspaceTool,
    deleteWorkspaceTool,
    lockWorkspaceTool,
    listRunsTool,
    getRunTool,
    createRunTool,
    manageRunTool,
    listVariablesTool,
    createVariableTool,
    updateVariableTool,
    deleteVariableTool,
    listProjectsTool,
    createProjectTool,
    updateProjectTool,
    deleteProjectTool,
    listTeamsTool,
    createTeamTool,
    deleteTeamTool,
    manageTeamMembersTool,
    setTeamWorkspaceAccessTool,
    listStateVersionsTool,
    getCurrentStateTool,
    listPolicySetsTool,
    createPolicySetTool,
    deletePolicySetTool,
    listNotificationsTool,
    createNotificationTool,
    deleteNotificationTool,
    getOrganizationTool,
    listVariableSetsTool,
    createVariableSetTool,
    deleteVariableSetTool,
    listRunTriggersTool,
    createRunTriggerTool,
    deleteRunTriggerTool
  ],
  triggers: [runCompleted, runTerminated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://app.terraform.io/api/v2/account/details',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.hashicorp.com/api/v2/status.json'
      }
    })
  }
});
