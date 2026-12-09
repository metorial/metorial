import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createScenario,
  downloadBlueprint,
  getCurrentUser,
  getExecutionStatus,
  getScenarioLogs,
  getUsage,
  listConnections,
  listDataStores,
  listDataStructures,
  listHooks,
  listOrganizations,
  listScenarios,
  listTeams,
  listUsers,
  manageConnection,
  manageDataStore,
  manageDataStoreRecords,
  manageHook,
  manageScenario
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    listDataStructures,
    getExecutionStatus,
    downloadBlueprint,
    listScenarios,
    manageScenario,
    createScenario,
    listConnections,
    manageConnection,
    listDataStores,
    manageDataStore,
    manageDataStoreRecords,
    listHooks,
    manageHook,
    listOrganizations,
    listTeams,
    listUsers,
    getScenarioLogs,
    getUsage
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://eu1.make.com/api/v2/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.make.com/api/v2/status.json'
      }
    })
  }
});
