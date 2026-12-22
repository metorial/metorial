import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createBranch,
  createDatabase,
  createDeployRequest,
  deleteDatabase,
  getDatabase,
  getOrganization,
  listAuditLogs,
  listBranches,
  listClusterSizes,
  listDatabases,
  listDeployRequests,
  listMembers,
  listRegions,
  manageBackup,
  manageBranch,
  manageDeployRequest,
  managePassword,
  manageServiceToken,
  manageWebhook,
  updateDatabase
} from './tools';
import { planetscaleBranchReady, planetscaleDatabaseEvents } from './triggers/database-events';
export let provider = Slate.create({
  spec,
  tools: [
    listDatabases,
    getDatabase,
    createDatabase,
    updateDatabase,
    deleteDatabase,
    listBranches,
    listRegions,
    listClusterSizes,
    createBranch,
    manageBranch,
    listDeployRequests,
    createDeployRequest,
    manageDeployRequest,
    managePassword,
    manageBackup,
    manageWebhook,
    manageServiceToken,
    getOrganization,
    listMembers,
    listAuditLogs
  ].map((tool: any) => tool.build()),
  triggerGroups: [planetscaleDatabaseEvents],
  triggers: [planetscaleBranchReady],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.planetscale.com/v1/organizations',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.planetscalestatus.com/api/v2/status.json'
      }
    })
  }
});
