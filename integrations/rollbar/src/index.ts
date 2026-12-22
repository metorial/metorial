import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createDeploy,
  createOccurrence,
  deleteOccurrence,
  getDeploy,
  getItem,
  getMetrics,
  getOccurrence,
  getVersion,
  listDeploys,
  listEnvironments,
  listItems,
  listOccurrences,
  listUsers,
  manageAccessTokens,
  manageNotificationRules,
  manageProject,
  manageRqlJob,
  manageServiceLinks,
  manageTeam,
  manageTeamMembers,
  manageTeamProjects,
  runRqlQuery,
  updateItem
} from './tools';
import { deployRecorded, itemCreated, projectEvents } from './triggers/project-events';
export let provider = Slate.create({
  spec,
  tools: [
    createOccurrence,
    deleteOccurrence,
    getDeploy,
    manageRqlJob,
    listItems,
    getItem,
    updateItem,
    listOccurrences,
    getOccurrence,
    createDeploy,
    listDeploys,
    manageProject,
    manageTeam,
    manageTeamMembers,
    manageTeamProjects,
    runRqlQuery,
    getMetrics,
    manageNotificationRules,
    listEnvironments,
    manageAccessTokens,
    manageServiceLinks,
    listUsers,
    getVersion
  ],
  triggerGroups: [projectEvents],
  triggers: [itemCreated, deployRecorded],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.rollbar.com/api/1/projects',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.rollbar.com/api/v2/status.json'
      }
    })
  }
});
