import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addApplication,
  addVariables,
  cancelBuild,
  createArtifactUrl,
  downloadArtifact,
  getApplication,
  getBuild,
  getCurrentUser,
  listApplications,
  listBuilds,
  listVariableGroups,
  manageCaches,
  startBuild
} from './tools';
import { buildCompleted, buildEvents, buildStarted } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listApplications,
    getApplication,
    addApplication,
    startBuild,
    getBuild,
    listBuilds,
    cancelBuild,
    createArtifactUrl,
    downloadArtifact,
    manageCaches,
    addVariables,
    listVariableGroups,
    getCurrentUser
  ],
  triggerGroups: [buildEvents],
  triggers: [buildStarted, buildCompleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.codemagic.io/apps',
          expectStatus: [401]
        }
      ]
    })
  }
});
