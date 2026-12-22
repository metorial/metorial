import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  cancelDeploymentTool,
  createDeploymentTool,
  createProjectTool,
  deleteProjectTool,
  getDeploymentEventsTool,
  getDeploymentTool,
  getProjectTool,
  listDeploymentsTool,
  listProjectsTool,
  manageAliasesTool,
  manageDeployHooksTool,
  manageDnsTool,
  manageDomainsTool,
  manageEdgeConfigTool,
  manageEnvVarsTool,
  manageTeamsTool,
  promoteDeploymentTool,
  updateProjectTool
} from './tools';
import { deploymentChanged, deploymentEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listProjectsTool,
    getProjectTool,
    createProjectTool,
    updateProjectTool,
    deleteProjectTool,
    listDeploymentsTool,
    getDeploymentTool,
    getDeploymentEventsTool,
    createDeploymentTool,
    cancelDeploymentTool,
    manageAliasesTool,
    manageDomainsTool,
    manageEnvVarsTool,
    manageDnsTool,
    manageTeamsTool,
    manageEdgeConfigTool,
    manageDeployHooksTool,
    promoteDeploymentTool
  ],
  triggerGroups: [deploymentEvents],
  triggers: [deploymentChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.vercel.com/v2/user',
          expectStatus: [403],
          bodyIncludes: 'missingToken'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.vercel-status.com/api/v2/status.json'
      }
    })
  }
});
