import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createTimeEntry,
  deleteTimeEntry,
  getClient,
  getMe,
  getProject,
  getReport,
  getTimeEntry,
  getWorkspace,
  listClients,
  listProjects,
  listTags,
  listTasks,
  listTimeEntries,
  listWorkspaceUsers,
  manageClient,
  manageProject,
  manageTag,
  manageTask,
  stopTimeEntry,
  updateTimeEntry
} from './tools';
import { timeEntryChanged, timeEntryChanges } from './triggers/time-entries';

export let provider = Slate.create({
  spec,
  tools: [
    createTimeEntry,
    getTimeEntry,
    updateTimeEntry,
    stopTimeEntry,
    deleteTimeEntry,
    listTimeEntries,
    manageProject,
    listProjects,
    manageClient,
    listClients,
    manageTag,
    listTags,
    manageTask,
    listTasks,
    getWorkspace,
    listWorkspaceUsers,
    getClient,
    getMe,
    getProject,
    getReport
  ],
  triggerGroups: [timeEntryChanges],
  triggers: [timeEntryChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.track.toggl.com/api/v9/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.toggl.com/api/v2/status.json'
      }
    })
  }
});
