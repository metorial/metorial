import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createApp,
  createGroup,
  createUser,
  deleteApp,
  deleteGroup,
  deleteUser,
  getApp,
  getGroup,
  getOrganization,
  getResource,
  getSourceControlConfig,
  getUser,
  getWorkflow,
  getWorkflowRun,
  listAccessTokens,
  listApps,
  listEnvironments,
  listFolders,
  listGroups,
  listPermissions,
  listResources,
  listSpaces,
  listUsers,
  listWorkflows,
  manageFolder,
  manageGroupMembers,
  managePermissions,
  manageSpace,
  manageUserAttributes,
  updateApp,
  updateGroup,
  updateUser
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    listUsers,
    getUser,
    createUser,
    updateUser,
    deleteUser,
    manageUserAttributes,
    listGroups,
    getGroup,
    getApp,
    getResource,
    getWorkflow,
    createGroup,
    updateGroup,
    deleteGroup,
    manageGroupMembers,
    listApps,
    createApp,
    updateApp,
    deleteApp,
    listFolders,
    manageFolder,
    managePermissions,
    listPermissions,
    listResources,
    listEnvironments,
    listWorkflows,
    getWorkflowRun,
    listSpaces,
    manageSpace,
    getSourceControlConfig,
    getOrganization,
    listAccessTokens
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.retool.com/api/v2/users',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.retool.com/api/v2/status.json'
      }
    })
  }
});
