import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelDeployment,
  createStack,
  deleteStack,
  getCurrentUser,
  getDeployment,
  getStack,
  listAuditLogs,
  listDeployments,
  listEnvironments,
  listOrgMembers,
  listPolicyPacks,
  listStacks,
  listStackUpdates,
  manageAccessTokens,
  manageEnvironment,
  manageStackTags,
  manageWebhooks,
  openEnvironment,
  searchResources,
  triggerDeployment
} from './tools';
import { stackEvents, triggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listStacks,
    getCurrentUser,
    getStack,
    createStack,
    deleteStack,
    triggerDeployment,
    getDeployment,
    listDeployments,
    cancelDeployment,
    listStackUpdates,
    manageStackTags,
    manageEnvironment,
    listEnvironments,
    openEnvironment,
    searchResources,
    listAuditLogs,
    listOrgMembers,
    manageAccessTokens,
    listPolicyPacks,
    manageWebhooks
  ],
  triggerGroups: [stackEvents],
  triggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.pulumi.com/api/user',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.pulumi.com/api/v2/status.json'
      }
    })
  }
});
