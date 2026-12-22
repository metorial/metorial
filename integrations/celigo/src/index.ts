import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createConnection,
  deleteConnection,
  downloadJobFile,
  getConnection,
  getFileUrl,
  getFlow,
  getFlowErrors,
  getJob,
  getTokenInfo,
  listConnections,
  listExports,
  listFlows,
  listImports,
  listIntegrations,
  listJobs,
  manageExport,
  manageFlow,
  manageImport,
  manageIntegration,
  manageState,
  manageUsers,
  resolveErrors,
  retryErrors,
  updateConnection
} from './tools';
import { flowJobCreated, flowJobs } from './triggers/flow-jobs';
export let provider = Slate.create({
  spec,
  tools: [
    getTokenInfo,
    downloadJobFile,
    getFileUrl,
    listConnections,
    getConnection,
    createConnection,
    updateConnection,
    deleteConnection,
    listFlows,
    getFlow,
    manageFlow,
    listExports,
    manageExport,
    listImports,
    manageImport,
    listIntegrations,
    manageIntegration,
    getFlowErrors,
    resolveErrors,
    retryErrors,
    listJobs,
    getJob,
    manageUsers,
    manageState
  ],
  triggerGroups: [flowJobs],
  triggers: [flowJobCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.integrator.io/v1/connections',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.celigo.com/api/v2/status.json'
      }
    })
  }
});
