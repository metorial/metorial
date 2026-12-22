import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createIncident,
  getAnalytics,
  getIncident,
  listEscalationPolicies,
  listIncidents,
  listOnCalls,
  listPriorities,
  listSchedules,
  listServices,
  listTeams,
  listUsers,
  manageBusinessService,
  manageMaintenanceWindow,
  manageService,
  manageServiceIntegration,
  sendEvent,
  updateIncident
} from './tools';
import { incidentEvents, incidentTriggers } from './triggers/incident-events';

export let provider = Slate.create({
  spec,
  tools: [
    listIncidents,
    getIncident,
    createIncident,
    updateIncident,
    listServices,
    manageService,
    manageServiceIntegration,
    manageBusinessService,
    listUsers,
    listOnCalls,
    listEscalationPolicies,
    listSchedules,
    listTeams,
    sendEvent,
    manageMaintenanceWindow,
    getAnalytics,
    listPriorities
  ],
  triggerGroups: [incidentEvents],
  triggers: incidentTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.pagerduty.com/users/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
