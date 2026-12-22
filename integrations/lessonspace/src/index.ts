import { Slate } from 'slates';
import { spec } from './spec';
import {
  deleteSessionRecordings,
  deleteSpaceRecordings,
  getFileUrl,
  getRecording,
  getSession,
  getTranscript,
  launchSpace,
  listSessions,
  listSpaces,
  listUsers,
  removeUser,
  updateSession
} from './tools';
import { sessionEnded, sessionEvents } from './triggers/session-events-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    launchSpace,
    listSessions,
    getSession,
    updateSession,
    getRecording,
    getTranscript,
    listSpaces,
    listUsers,
    removeUser,
    deleteSessionRecordings,
    deleteSpaceRecordings,
    getFileUrl
  ],
  triggerGroups: [sessionEvents],
  triggers: [sessionEnded]
});
