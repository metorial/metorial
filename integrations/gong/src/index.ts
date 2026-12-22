import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addCallMedia,
  assignProspectsToFlow,
  browseLibrary,
  createCall,
  createMeeting,
  deleteMeeting,
  erasePrivacyData,
  getCallDetails,
  getCallTranscripts,
  getCrmData,
  getCrmMetadata,
  getScorecards,
  getSettingsDefinitions,
  getUser,
  getUserActivityStats,
  listCalls,
  listFlows,
  listUsers,
  listUsersByFilter,
  listWorkspaces,
  lookupPrivacyData,
  manageCallUserAccess,
  pushDigitalInteraction,
  unassignProspectFromFlow,
  updateMeeting
} from './tools';
import { callRecordingAvailable, gongCallEvents } from './triggers/calls-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    listCalls,
    createCall,
    addCallMedia,
    getCallDetails,
    getCallTranscripts,
    listUsers,
    getUser,
    listUsersByFilter,
    getUserActivityStats,
    getScorecards,
    getSettingsDefinitions,
    listFlows,
    assignProspectsToFlow,
    unassignProspectFromFlow,
    browseLibrary,
    createMeeting,
    updateMeeting,
    deleteMeeting,
    manageCallUserAccess,
    lookupPrivacyData,
    erasePrivacyData,
    listWorkspaces,
    pushDigitalInteraction,
    getCrmData,
    getCrmMetadata
  ],
  triggerGroups: [gongCallEvents],
  triggers: [callRecordingAvailable],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.gong.io/v2/users',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.gong.io/api/v2/status.json'
      }
    })
  }
});
