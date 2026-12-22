import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getBuild,
  getBuildRequest,
  getCurrentUser,
  getJobLog,
  getRepository,
  lintTravisYml,
  listBranches,
  listBuildRequests,
  listBuilds,
  listRepositories,
  manageBuild,
  manageCaches,
  manageCrons,
  manageEnvVars,
  manageJob,
  manageJobLog,
  manageRepositorySettings,
  triggerBuild
} from './tools';
import { buildEvents, buildFinished } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listRepositories,
    getRepository,
    listBuilds,
    getBuild,
    triggerBuild,
    manageBuild,
    manageJob,
    getJobLog,
    manageEnvVars,
    manageCrons,
    manageCaches,
    listBranches,
    lintTravisYml,
    listBuildRequests,
    getCurrentUser,
    getBuildRequest,
    manageRepositorySettings,
    manageJobLog
  ],
  triggerGroups: [buildEvents],
  triggers: [buildFinished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.travis-ci.com/user',
          expectStatus: [401, 403, 404]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.traviscistatus.com/api/v2/status.json'
      }
    })
  }
});
