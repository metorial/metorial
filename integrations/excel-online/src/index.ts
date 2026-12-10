import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  findWorkbooks,
  invokeFunction,
  manageCharts,
  manageNamedItems,
  manageSessions,
  manageTableColumns,
  manageTableRows,
  manageTables,
  manageWorksheets,
  readRange,
  sortFilterTable,
  writeRange
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    findWorkbooks,
    manageWorksheets,
    readRange,
    writeRange,
    manageTables,
    manageTableRows,
    manageTableColumns,
    sortFilterTable,
    manageCharts,
    manageNamedItems,
    invokeFunction,
    manageSessions
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://graph.microsoft.com/v1.0/me',
          expectStatus: [401],
          bodyIncludes: 'InvalidAuthenticationToken'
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
