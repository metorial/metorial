import { Slate } from 'slates';
import { spec } from './spec';
import {
  deleteJob,
  getBuild,
  getCurrentUser,
  getDevice,
  getDeviceStatus,
  getJob,
  getPlatformStatus,
  getTunnel,
  getUserConcurrency,
  listBuilds,
  listDevices,
  listJobs,
  listStorageFiles,
  listSupportedPlatforms,
  listTeams,
  listTunnels,
  listUsers,
  stopJob,
  stopTunnel,
  updateJob
} from './tools';
import {
  realJobResult,
  resultEvents,
  virtualJobResult,
  visualBuildCompleted
} from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listJobs,
    getJob,
    updateJob,
    stopJob,
    deleteJob,
    listBuilds,
    getBuild,
    getCurrentUser,
    getDevice,
    getTunnel,
    listDevices,
    getDeviceStatus,
    listTunnels,
    stopTunnel,
    getPlatformStatus,
    listSupportedPlatforms,
    listUsers,
    listTeams,
    getUserConcurrency,
    listStorageFiles
  ],
  triggerGroups: [resultEvents],
  triggers: [virtualJobResult, realJobResult, visualBuildCompleted]
});
