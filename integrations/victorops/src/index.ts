import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createIncident,
  createOnCallOverride,
  deleteRoutingKey,
  getIncident,
  getOnCall,
  getShiftLog,
  getTeamRotations,
  listChatMessages,
  listIncidents,
  manageEscalationPolicy,
  manageIncident,
  manageIncidentNotes,
  manageMaintenanceMode,
  manageRoutingKeys,
  manageTeam,
  manageUser,
  searchIncidentHistory,
  sendChatMessage
} from './tools';
import { incidentEvents, incidentTriggers } from './triggers/incident-events-trigger-group';

export let provider = Slate.create({
  spec,
  triggerGroups: [incidentEvents],
  triggers: incidentTriggers,
  tools: [
    getIncident,
    deleteRoutingKey,
    listChatMessages,
    listIncidents,
    createIncident,
    manageIncident,
    manageIncidentNotes,
    getOnCall,
    createOnCallOverride,
    manageUser,
    manageTeam,
    manageEscalationPolicy,
    manageRoutingKeys,
    manageMaintenanceMode,
    searchIncidentHistory,
    sendChatMessage,
    getTeamRotations,
    getShiftLog
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.victorops.com/api-public/v1/user',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.victorops.com/api/v2/status.json'
      }
    })
  }
});
