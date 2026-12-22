import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createActionItem,
  createAlert,
  createHeartbeat,
  createIncident,
  deleteActionItem,
  deleteIncident,
  getActionItem,
  getAlert,
  getCurrentUser,
  getIncident,
  listActionItems,
  listAlerts,
  listEnvironments,
  listEscalationPolicies,
  listHeartbeats,
  listIncidents,
  listOnCall,
  listSchedules,
  listServices,
  listSeverities,
  listTeams,
  listUsers,
  listWorkflows,
  manageAlert,
  manageHeartbeat,
  updateActionItem,
  updateIncident
} from './tools';
import { incidentEvents, incidentTriggers } from './triggers/incident-events-trigger-group';

export let provider = Slate.create({
  spec,
  triggerGroups: [incidentEvents],
  triggers: incidentTriggers,
  tools: [
    getCurrentUser,
    getAlert,
    deleteIncident,
    getActionItem,
    deleteActionItem,
    manageHeartbeat,
    listIncidents,
    getIncident,
    createIncident,
    updateIncident,
    listAlerts,
    createAlert,
    manageAlert,
    listOnCall,
    listSchedules,
    listEscalationPolicies,
    listServices,
    listTeams,
    listUsers,
    listActionItems,
    createActionItem,
    updateActionItem,
    listHeartbeats,
    createHeartbeat,
    listWorkflows,
    listSeverities,
    listEnvironments
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.rootly.com/v1/incidents',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.rootly.com/api/v2/status.json'
      }
    })
  }
});
