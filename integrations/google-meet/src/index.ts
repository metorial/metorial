import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addMemberTool,
  createSpaceTool,
  endActiveConferenceTool,
  getConferenceRecordTool,
  getMemberTool,
  getParticipantSessionsTool,
  getParticipantSessionTool,
  getParticipantTool,
  getRecordingTool,
  getSmartNoteTool,
  getSpaceTool,
  getTranscriptEntryTool,
  getTranscriptTool,
  listConferenceRecordsTool,
  listMembersTool,
  listParticipantsTool,
  listRecordingsTool,
  listSmartNotesTool,
  listTranscriptEntriesTool,
  listTranscriptsTool,
  removeMemberTool,
  updateSpaceTool
} from './tools';
import { meetArtifactEvents, recordingReady, transcriptReady } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    createSpaceTool,
    getSpaceTool,
    updateSpaceTool,
    endActiveConferenceTool,
    addMemberTool,
    getMemberTool,
    listMembersTool,
    removeMemberTool,
    listConferenceRecordsTool,
    getConferenceRecordTool,
    getParticipantTool,
    listParticipantsTool,
    getParticipantSessionTool,
    getParticipantSessionsTool,
    listRecordingsTool,
    getRecordingTool,
    listSmartNotesTool,
    getSmartNoteTool,
    listTranscriptsTool,
    getTranscriptTool,
    getTranscriptEntryTool,
    listTranscriptEntriesTool
  ],
  triggerGroups: [meetArtifactEvents],
  triggers: [transcriptReady, recordingReady],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://meet.googleapis.com/v2/conferenceRecords',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Meet']
      }
    })
  }
});
