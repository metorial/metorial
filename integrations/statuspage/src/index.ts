import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createIncident,
  getIncident,
  getPage,
  listComponents,
  listIncidents,
  listIncidentTemplates,
  listPages,
  listSubscribers,
  manageComponent,
  manageComponentGroup,
  manageMetric,
  managePostmortem,
  manageSubscriber,
  submitMetricData,
  updateIncident,
  updatePage
} from './tools';
import {
  incidentUpdatePosted,
  incidentUpdates
} from './triggers/incident-updates-trigger-group';

export let provider = Slate.create({
  spec,
  triggerGroups: [incidentUpdates],
  triggers: [incidentUpdatePosted],
  tools: [
    listPages,
    manageMetric,
    getPage,
    updatePage,
    listComponents,
    manageComponent,
    manageComponentGroup,
    listIncidents,
    getIncident,
    createIncident,
    updateIncident,
    listIncidentTemplates,
    manageSubscriber,
    listSubscribers,
    submitMetricData,
    managePostmortem
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.statuspage.io/v1/pages',
          expectStatus: [401]
        }
      ]
    })
  }
});
