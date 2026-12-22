import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  alertAction,
  createAlert,
  createIncident,
  getAccount,
  getAlert,
  getAlertRequestStatus,
  getIncident,
  getIncidentRequestStatus,
  getOnCall,
  getTeam,
  getUser,
  incidentAction,
  listAlertLogs,
  listAlertNotes,
  listAlerts,
  listEscalations,
  listIncidents,
  listSchedules,
  listServices,
  listTeams,
  listUsers,
  manageEscalation,
  manageSchedule,
  manageScheduleOverride,
  manageService,
  manageTeam,
  manageUser,
  updateAlert
} from './tools';
import { alertCreated, alertEvents } from './triggers/alert-events';

export let provider = Slate.create({
  spec,
  tools: [
    createAlert,
    getAlert,
    listAlerts,
    updateAlert,
    alertAction,
    listAlertNotes,
    listAlertLogs,
    getAlertRequestStatus,
    createIncident,
    getIncident,
    listIncidents,
    incidentAction,
    getIncidentRequestStatus,
    manageSchedule,
    listSchedules,
    getOnCall,
    manageScheduleOverride,
    manageEscalation,
    listEscalations,
    manageTeam,
    listTeams,
    getTeam,
    manageUser,
    listUsers,
    getUser,
    manageService,
    listServices,
    getAccount
  ],
  triggerGroups: [alertEvents],
  triggers: [alertCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.opsgenie.com/v2/account',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.opsgenie.com/api/v2/status.json'
      }
    })
  }
});
