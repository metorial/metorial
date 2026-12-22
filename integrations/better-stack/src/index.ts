import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  exportDashboard,
  listDashboards,
  listIncidents,
  listMonitors,
  manageAlert,
  manageHeartbeat,
  manageIncident,
  manageIncomingWebhook,
  manageMonitor,
  manageOnCall,
  manageSource,
  manageStatusPage
} from './tools';
import { triggerGroups, triggers } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    listMonitors,
    manageMonitor,
    listIncidents,
    manageIncident,
    manageHeartbeat,
    manageStatusPage,
    manageOnCall,
    manageSource,
    listDashboards,
    manageAlert,
    manageIncomingWebhook,
    exportDashboard
  ],
  triggerGroups,
  triggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://uptime.betterstack.com/api/v2/monitors',
          expectStatus: [401]
        }
      ]
    })
  }
});
