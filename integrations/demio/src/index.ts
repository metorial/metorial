import { Slate } from 'slates';
import { spec } from './spec';
import {
  checkConnection,
  getEvent,
  getEventSession,
  getParticipants,
  listEvents,
  registerParticipant
} from './tools';
import {
  sessionActivity,
  sessionCompletion,
  webinarAttendanceReported,
  webinarFinished,
  webinarNoShowReported,
  webinarRegistrationReported
} from './triggers/session-activity';
export let provider = Slate.create({
  spec,
  tools: [
    listEvents,
    getEvent,
    registerParticipant,
    getParticipants,
    checkConnection,
    getEventSession
  ],
  triggerGroups: [sessionActivity, sessionCompletion],
  triggers: [
    webinarRegistrationReported,
    webinarFinished,
    webinarAttendanceReported,
    webinarNoShowReported
  ]
});
