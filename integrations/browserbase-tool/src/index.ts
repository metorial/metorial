import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  completeSession,
  createContext,
  createSession,
  deleteContext,
  deleteDownload,
  deleteExtension,
  fetchPage,
  getContext,
  getDownload,
  getExtension,
  getProject,
  getProjectUsage,
  getSession,
  getSessionDebugInfo,
  getSessionLogs,
  getSessionRecording,
  listDownloads,
  listProjects,
  listSessions,
  updateContext,
  uploadExtension,
  uploadSessionFile,
  webSearch
} from './tools';
import {
  functionBuildFinished,
  functionInvocationFinished,
  navigationBlocked,
  projectEvents
} from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    createSession,
    listSessions,
    getSession,
    completeSession,
    getSessionDebugInfo,
    getSessionLogs,
    getSessionRecording,
    createContext,
    getContext,
    updateContext,
    deleteContext,
    uploadExtension,
    getExtension,
    deleteExtension,
    listProjects,
    getProject,
    getProjectUsage,
    fetchPage,
    webSearch,
    uploadSessionFile,
    listDownloads,
    getDownload,
    deleteDownload
  ],
  triggerGroups: [projectEvents],
  triggers: [navigationBlocked, functionInvocationFinished, functionBuildFinished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.browserbase.com/v1/sessions',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.browserbase.com/api/v2/status.json'
      }
    })
  }
});
