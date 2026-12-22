import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createApp,
  createLogSession,
  deleteApp,
  getAccount,
  getApp,
  listApps,
  manageAddons,
  manageBuildpacks,
  manageBuilds,
  manageCollaborators,
  manageConfigVars,
  manageDomains,
  manageDynos,
  manageLogDrains,
  managePipelines,
  manageReleases,
  scaleFormation,
  updateApp
} from './tools';
import { appEvents, buildChanged, releaseChanged } from './triggers';
export let provider = Slate.create({
  spec,
  triggerGroups: [appEvents],
  triggers: [buildChanged, releaseChanged],
  tools: [
    listApps,
    getApp,
    createApp,
    updateApp,
    deleteApp,
    manageDynos,
    scaleFormation,
    manageAddons,
    manageConfigVars,
    manageBuilds,
    manageBuildpacks,
    manageReleases,
    manageDomains,
    manageCollaborators,
    managePipelines,
    manageLogDrains,
    createLogSession,
    getAccount
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.heroku.com/account',
          expectStatus: [401],
          headers: {
            Accept: 'application/vnd.heroku+json; version=3'
          }
        }
      ],
      status: {
        format: 'heroku',
        url: 'https://status.heroku.com/api/v4/current-status'
      }
    })
  }
});
