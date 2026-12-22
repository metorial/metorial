import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createConnectSession,
  getRecords,
  listConnections,
  listFunctions,
  listIntegrations,
  listProviders,
  manageConnection,
  manageConnectionMetadata,
  manageIntegration,
  manageSync,
  proxyRequest,
  triggerAction
} from './tools';
import { syncedRecords, syncedRecordTriggers } from './triggers/synced-records';
export let provider = Slate.create({
  spec,
  tools: [
    listIntegrations,
    listFunctions,
    listProviders,
    manageIntegration,
    listConnections,
    manageConnection,
    proxyRequest,
    manageSync,
    getRecords,
    triggerAction,
    createConnectSession,
    manageConnectionMetadata
  ],
  triggerGroups: [syncedRecords],
  triggers: syncedRecordTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.nango.dev/connection',
          expectStatus: [401]
        }
      ]
    })
  }
});
