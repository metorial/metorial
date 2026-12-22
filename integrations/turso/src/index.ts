import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createDatabase,
  createDatabaseToken,
  createGroup,
  createGroupToken,
  deleteDatabase,
  deleteGroup,
  getCurrentUser,
  getDatabase,
  getGroup,
  getOrganization,
  invalidateDatabaseTokens,
  invalidateGroupTokens,
  listAuditLogs,
  listDatabases,
  listGroups,
  listLocations,
  listOrganizations,
  manageApiTokens,
  manageGroupLocations,
  manageMembers,
  transferGroup,
  unarchiveGroup,
  updateDatabaseConfiguration
} from './tools';
import { auditEvents, auditLogCreated } from './triggers/audit-events';
export let provider = Slate.create({
  spec,
  triggerGroups: [auditEvents],
  tools: [
    getCurrentUser,
    listOrganizations,
    listDatabases,
    createDatabase,
    getDatabase,
    deleteDatabase,
    updateDatabaseConfiguration,
    createDatabaseToken,
    invalidateDatabaseTokens,
    listGroups,
    createGroup,
    getGroup,
    deleteGroup,
    manageGroupLocations,
    createGroupToken,
    invalidateGroupTokens,
    transferGroup,
    unarchiveGroup,
    listLocations,
    getOrganization,
    manageMembers,
    manageApiTokens,
    listAuditLogs
  ],
  triggers: [auditLogCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.turso.tech/v1/organizations',
          expectStatus: [401]
        }
      ]
    })
  }
});
