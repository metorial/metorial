import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteError,
  getError,
  getErrorTrends,
  getEvent,
  getOrganization,
  getPivots,
  getProject,
  getStability,
  listErrors,
  listEventFields,
  listEvents,
  listOrganizations,
  listProjects,
  listReleases,
  manageCollaborators,
  manageComments,
  manageProject,
  manageSavedSearches,
  updateError
} from './tools';
import { errorEvents, errorOccurred } from './triggers/error-events';
export let provider = Slate.create({
  spec,
  tools: [
    getOrganization,
    listEventFields,
    deleteError,
    listOrganizations,
    listProjects,
    getProject,
    manageProject,
    listErrors,
    getError,
    updateError,
    listEvents,
    getEvent,
    getErrorTrends,
    listReleases,
    manageCollaborators,
    manageComments,
    getStability,
    getPivots,
    manageSavedSearches
  ],
  triggerGroups: [errorEvents],
  triggers: [errorOccurred],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.bugsnag.com/user',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.bugsnag.com/api/v2/status.json'
      }
    })
  }
});
