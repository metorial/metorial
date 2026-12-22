import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelDowntime,
  deleteDashboard,
  deleteIncident,
  deleteMonitor,
  deleteSlo,
  getDashboard,
  getDowntime,
  getEvent,
  getIncident,
  getMetricMetadata,
  getMonitor,
  getSlo,
  listActiveMetrics,
  listDashboards,
  listDowntimes,
  listEvents,
  listHosts,
  listIncidents,
  listMonitors,
  listSlos,
  listSyntheticsTests,
  listUsers,
  manageDashboard,
  manageIncident,
  manageMonitor,
  manageSlo,
  manageSynthetics,
  muteMonitor,
  postEvent,
  queryMetrics,
  scheduleDowntime,
  searchLogs,
  submitLogs,
  submitMetrics,
  triggerSynthetics
} from './tools';
import { monitorEventRecorded, monitorEvents } from './triggers/monitor-events';
export let provider = Slate.create({
  spec,
  tools: [
    queryMetrics,
    submitMetrics,
    listActiveMetrics,
    getMetricMetadata,
    manageMonitor,
    listMonitors,
    getMonitor,
    deleteMonitor,
    muteMonitor,
    manageDashboard,
    listDashboards,
    getDashboard,
    deleteDashboard,
    postEvent,
    listEvents,
    getEvent,
    manageIncident,
    listIncidents,
    getIncident,
    deleteIncident,
    searchLogs,
    submitLogs,
    manageSlo,
    listSlos,
    getSlo,
    deleteSlo,
    manageSynthetics,
    listSyntheticsTests,
    triggerSynthetics,
    listUsers,
    listHosts,
    scheduleDowntime,
    listDowntimes,
    getDowntime,
    cancelDowntime
  ],
  triggerGroups: [monitorEvents],
  triggers: [monitorEventRecorded],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.datadoghq.com/api/v1/validate',
          expectStatus: [403]
        }
      ]
    })
  }
});
