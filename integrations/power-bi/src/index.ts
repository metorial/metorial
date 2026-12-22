import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  assignWorkspaceCapacity,
  executeDaxQuery,
  exportReport,
  generateEmbedToken,
  getDataset,
  listApps,
  listCapacities,
  listDashboards,
  listDataflows,
  listDatasets,
  listGateways,
  listReports,
  listWorkspaces,
  managePipeline,
  manageReport,
  manageWorkspace,
  manageWorkspaceUsers,
  pushData,
  refreshDataflow,
  refreshDataset,
  updateDatasetParameters
} from './tools';
import {
  datasetRefreshCompleted,
  datasetRefreshEvents,
  datasetRefreshFailed
} from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listWorkspaces,
    manageWorkspace,
    manageWorkspaceUsers,
    listDatasets,
    getDataset,
    refreshDataset,
    updateDatasetParameters,
    pushData,
    listReports,
    manageReport,
    exportReport,
    listDashboards,
    executeDaxQuery,
    generateEmbedToken,
    managePipeline,
    listDataflows,
    refreshDataflow,
    listGateways,
    listApps,
    listCapacities,
    assignWorkspaceCapacity
  ],
  triggerGroups: [datasetRefreshEvents],
  triggers: [datasetRefreshCompleted, datasetRefreshFailed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.powerbi.com/v1.0/myorg/groups',
          expectStatus: [403]
        },
        {
          name: 'identity_service',
          url: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
          expectStatus: [200],
          bodyIncludes: '"keys"'
        }
      ]
    })
  }
});
