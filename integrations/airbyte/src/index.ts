import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';

import {
  cancelJobTool,
  createConnectionTool,
  createDestinationTool,
  createPermissionTool,
  createSourceTool,
  createTagTool,
  createWorkspaceTool,
  deleteConnectionTool,
  deleteDestinationTool,
  deletePermissionTool,
  deleteSourceTool,
  deleteTagTool,
  deleteWorkspaceTool,
  getConnectionTool,
  getDestinationTool,
  getJobTool,
  getSourceTool,
  getStreamPropertiesTool,
  getWorkspaceTool,
  listConnectionsTool,
  listDestinationDefinitionsTool,
  listDestinationsTool,
  listJobsTool,
  listOrganizationsTool,
  listPermissionsTool,
  listSourceDefinitionsTool,
  listSourcesTool,
  listTagsTool,
  listWorkspacesTool,
  triggerSyncTool,
  updateConnectionTool,
  updateDestinationTool,
  updateSourceTool,
  updateTagTool,
  updateWorkspaceTool
} from './tools';
import { syncJobEvents, triggers } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listSourcesTool,
    getSourceTool,
    createSourceTool,
    updateSourceTool,
    deleteSourceTool,
    listDestinationsTool,
    getDestinationTool,
    createDestinationTool,
    updateDestinationTool,
    deleteDestinationTool,
    listConnectionsTool,
    getConnectionTool,
    createConnectionTool,
    updateConnectionTool,
    deleteConnectionTool,
    triggerSyncTool,
    getJobTool,
    listJobsTool,
    cancelJobTool,
    listWorkspacesTool,
    getWorkspaceTool,
    listOrganizationsTool,
    listSourceDefinitionsTool,
    listDestinationDefinitionsTool,
    createWorkspaceTool,
    updateWorkspaceTool,
    deleteWorkspaceTool,
    getStreamPropertiesTool,
    listPermissionsTool,
    createPermissionTool,
    deletePermissionTool,
    listTagsTool,
    createTagTool,
    updateTagTool,
    deleteTagTool
  ],
  triggerGroups: [syncJobEvents],
  triggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.airbyte.com/v1/workspaces',
          expectStatus: [401]
        }
      ]
    })
  }
});
