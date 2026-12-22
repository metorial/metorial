import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getErrorDetails,
  listAccounts,
  listOutages,
  listProjects,
  manageCheckIns,
  manageDeployments,
  manageEnvironments,
  manageError,
  manageProject,
  manageTeams,
  manageUptime,
  queryInsights,
  reportCheckIn,
  reportError,
  searchErrors,
  sendEvents
} from './tools';
import { errorCreated, projectEvents } from './triggers/project-events';
export let provider = Slate.create({
  spec,
  tools: [
    listProjects,
    listAccounts,
    manageProject,
    searchErrors,
    getErrorDetails,
    manageError,
    manageUptime,
    listOutages,
    manageCheckIns,
    manageDeployments,
    manageTeams,
    queryInsights,
    sendEvents,
    reportCheckIn,
    reportError,
    manageEnvironments
  ],
  triggerGroups: [projectEvents],
  triggers: [errorCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://app.honeybadger.io/v2/projects',
          expectStatus: [403]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.honeybadger.io/api/v2/status.json'
      }
    })
  }
});
