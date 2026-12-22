import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  attachDomain,
  createDeployment,
  createRoute,
  createTail,
  deleteDeployment,
  deleteRoute,
  deleteScript,
  deleteSecret,
  deleteTail,
  detachDomain,
  getDeployment,
  getDomain,
  getSchedules,
  getScript,
  getScriptContent,
  getSecret,
  getSubdomain,
  getVersion,
  getWorkerSettings,
  listDeployments,
  listDomains,
  listRoutes,
  listScripts,
  listSecrets,
  listTails,
  listTelemetryKeys,
  listVersions,
  putScriptContent,
  putSecret,
  queryTelemetry,
  setScriptSubdomain,
  updateRoute,
  updateSchedules,
  updateScriptSettings,
  uploadVersion,
  uploadWorkerModule
} from './tools';
import { workerDeploymentCreated, workerDeployments } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listScripts,
    uploadWorkerModule,
    getScript,
    getScriptContent,
    putScriptContent,
    deleteScript,
    listVersions,
    getVersion,
    uploadVersion,
    listDeployments,
    getDeployment,
    createDeployment,
    deleteDeployment,
    listSecrets,
    getSecret,
    putSecret,
    deleteSecret,
    getWorkerSettings,
    updateScriptSettings,
    getSchedules,
    updateSchedules,
    listDomains,
    getDomain,
    attachDomain,
    detachDomain,
    listRoutes,
    createRoute,
    updateRoute,
    deleteRoute,
    getSubdomain,
    setScriptSubdomain,
    createTail,
    listTails,
    deleteTail,
    queryTelemetry,
    listTelemetryKeys
  ],
  triggerGroups: [workerDeployments],
  triggers: [workerDeploymentCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.cloudflare.com/client/v4/ips',
          expectStatus: [200],
          bodyIncludes: '"success":true'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.cloudflare.com/client/v4/user/tokens/verify',
          expectStatus: [400],
          bodyIncludes: '1001'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.cloudflarestatus.com/api/v2/status.json'
      }
    })
  }
});
