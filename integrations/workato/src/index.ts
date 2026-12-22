import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deployProjectTool,
  exportPackageTool,
  getJobTool,
  getRecipeTool,
  getRecipeVersionsTool,
  getWorkspaceInfoTool,
  listConnectionsTool,
  listDeploymentsTool,
  listJobsTool,
  listProjectsTool,
  listRecipesTool,
  manageApiEndpointsTool,
  manageConnectionTool,
  manageDataTableTool,
  manageEnvironmentPropertiesTool,
  manageEventTopicTool,
  manageFolderTool,
  manageLookupTableTool,
  manageRecipeTool,
  startStopRecipeTool
} from './tools';
import { recipeAudit, recipeAuditTriggers } from './triggers/recipe-audit';
export let provider = Slate.create({
  spec,
  tools: [
    listRecipesTool.build(),
    getRecipeTool.build(),
    manageRecipeTool.build(),
    startStopRecipeTool.build(),
    getRecipeVersionsTool.build(),
    listConnectionsTool.build(),
    manageConnectionTool.build(),
    listJobsTool.build(),
    getJobTool.build(),
    listProjectsTool.build(),
    manageFolderTool.build(),
    deployProjectTool.build(),
    listDeploymentsTool.build(),
    exportPackageTool.build(),
    manageLookupTableTool.build(),
    manageEventTopicTool.build(),
    manageDataTableTool.build(),
    manageEnvironmentPropertiesTool.build(),
    manageApiEndpointsTool.build(),
    getWorkspaceInfoTool.build()
  ],
  triggerGroups: [recipeAudit],
  triggers: recipeAuditTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.workato.com/api/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.workato.com/api/v2/status.json'
      }
    })
  }
});
