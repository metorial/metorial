import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getMetrics,
  getService,
  listDeploys,
  listPostgres,
  listServiceInstances,
  listServices,
  listWorkspaces,
  manageBlueprints,
  manageCustomDomains,
  manageDeploys,
  manageDisks,
  manageEnvGroups,
  manageEnvVars,
  manageEvents,
  manageJobs,
  manageKeyValue,
  manageMaintenance,
  managePostgres,
  manageProjects,
  manageRegistryCredentials,
  manageSecretFiles,
  manageService,
  manageWebhooks,
  queryLogs,
  scaleService,
  updateService
} from './tools';
import { deployEvents, deployTriggers } from './triggers/deploy-events';
export let provider = Slate.create({
  spec,
  tools: [
    listServices,
    getService,
    updateService,
    manageService,
    listDeploys,
    manageDeploys,
    manageEnvVars,
    manageSecretFiles,
    scaleService,
    manageCustomDomains,
    managePostgres,
    listPostgres,
    manageKeyValue,
    manageEnvGroups,
    manageJobs,
    manageDisks,
    listServiceInstances,
    manageEvents,
    queryLogs,
    getMetrics,
    manageProjects,
    manageBlueprints,
    manageRegistryCredentials,
    manageWebhooks,
    manageMaintenance,
    listWorkspaces
  ],
  triggerGroups: [deployEvents],
  triggers: deployTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.render.com/',
          expectStatus: [200],
          depth: 'edge'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.render.com/v1/services',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.render.com/api/v2/status.json'
      }
    })
  }
});
