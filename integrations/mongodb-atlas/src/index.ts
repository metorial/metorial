import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getClusterMetricsTool,
  getPerformanceAdvisorTool,
  listAccessLogsTool,
  listEventsTool,
  listProjectsTool,
  manageAlertsTool,
  manageBackupsTool,
  manageClusterTool,
  manageDatabaseUserTool,
  manageFlexClusterTool,
  manageIpAccessListTool,
  manageMaintenanceWindowTool,
  manageNetworkPeeringTool,
  manageOnlineArchiveTool,
  manageSearchIndexesTool
} from './tools';
import { atlasClusterEvents, atlasClusterReady } from './triggers/cluster-ready';
export let provider = Slate.create({
  spec,
  tools: [
    listProjectsTool,
    manageClusterTool,
    manageDatabaseUserTool,
    manageIpAccessListTool,
    manageAlertsTool,
    manageBackupsTool,
    getClusterMetricsTool,
    listAccessLogsTool,
    manageSearchIndexesTool,
    getPerformanceAdvisorTool,
    manageFlexClusterTool,
    manageNetworkPeeringTool,
    manageMaintenanceWindowTool,
    listEventsTool,
    manageOnlineArchiveTool
  ],
  triggerGroups: [atlasClusterEvents],
  triggers: [atlasClusterReady],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://cloud.mongodb.com/api/atlas/v2',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.mongodb.com/api/v2/status.json'
      }
    })
  }
});
