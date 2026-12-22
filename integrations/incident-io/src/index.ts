import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createIncident,
  createScheduleOverride,
  deleteScheduleOverride,
  editIncident,
  getCatalogEntry,
  getIdentity,
  getIncident,
  getSchedule,
  getScheduleEntries,
  getStatusPageIncident,
  listAlertSources,
  listAlerts,
  listCatalogEntries,
  listCatalogTypes,
  listFollowUps,
  listIncidentRolesAndTypes,
  listIncidents,
  listSchedules,
  listSeveritiesAndStatuses,
  listStatusPages,
  listUsers,
  listWorkflows,
  manageCatalogEntry,
  manageStatusPageIncident,
  sendAlertEvent
} from './tools';
import { incidentEvents, incidentTriggers } from './triggers/incident-events-trigger-group';

export let provider = Slate.create({
  spec,
  triggerGroups: [incidentEvents],
  triggers: incidentTriggers,
  tools: [
    getIdentity,
    getSchedule,
    deleteScheduleOverride,
    getCatalogEntry,
    listStatusPages,
    getStatusPageIncident,
    listAlertSources,
    listIncidents,
    getIncident,
    createIncident,
    editIncident,
    listAlerts,
    sendAlertEvent,
    listSchedules,
    getScheduleEntries,
    createScheduleOverride,
    listCatalogTypes,
    listCatalogEntries,
    manageCatalogEntry,
    listSeveritiesAndStatuses,
    listIncidentRolesAndTypes,
    listFollowUps,
    manageStatusPageIncident,
    listUsers,
    listWorkflows
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.incident.io/v2/incidents',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.incident.io/api/v2/status.json'
      }
    })
  }
});
