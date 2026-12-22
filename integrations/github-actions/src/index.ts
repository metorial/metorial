import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  controlWorkflowRun,
  getCurrentUser,
  getWorkflowRun,
  getWorkflowRunLogs,
  listArtifacts,
  listPendingDeployments,
  listWorkflowRuns,
  listWorkflows,
  manageArtifact,
  manageCaches,
  managePermissions,
  manageRunners,
  manageSecrets,
  manageVariables,
  manageWorkflowState,
  triggerWorkflow
} from './tools';
import { workflowEvents, workflowTriggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    listPendingDeployments,
    listWorkflows,
    triggerWorkflow,
    manageWorkflowState,
    listWorkflowRuns,
    getWorkflowRun,
    controlWorkflowRun,
    getWorkflowRunLogs,
    listArtifacts,
    manageArtifact,
    manageSecrets,
    manageVariables,
    manageCaches,
    manageRunners,
    managePermissions
  ],
  triggerGroups: [workflowEvents],
  triggers: workflowTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.github.com/emojis',
          expectStatus: [200],
          bodyIncludes: '"octocat"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.github.com/user',
          expectStatus: [401],
          bodyIncludes: 'Requires authentication'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.githubstatus.com/api/v2/status.json'
      }
    })
  }
});
