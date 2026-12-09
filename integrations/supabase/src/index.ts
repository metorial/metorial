import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getAuthConfig,
  getDatabaseSchema,
  getProject,
  getProjectHealth,
  getProjectLogs,
  invokeRpc,
  listOrganizations,
  listProjects,
  manageAuthUsers,
  manageEdgeFunctions,
  manageProject,
  manageSecrets,
  manageStorageBuckets,
  manageStorageObjects,
  manageTableRows,
  queryTable,
  runQuery
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    listProjects,
    getProject,
    manageProject,
    listOrganizations,
    runQuery,
    queryTable,
    manageTableRows,
    manageEdgeFunctions,
    manageSecrets,
    manageStorageBuckets,
    manageStorageObjects,
    manageAuthUsers,
    invokeRpc,
    getAuthConfig,
    getProjectHealth,
    getProjectLogs,
    getDatabaseSchema
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.supabase.com/v1/projects',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.supabase.com/api/v2/status.json'
      }
    })
  }
});
