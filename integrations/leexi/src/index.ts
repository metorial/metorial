import { Slate } from 'slates';
import { spec } from './spec';
import {
  createCall,
  createMeetingEvent,
  deleteMeetingEvent,
  getCall,
  getCallNote,
  getMeetingEvent,
  getPresignedUrl,
  launchMeetingAssistant,
  listCallNotes,
  listCalls,
  listMeetingEvents,
  listTeams,
  listUsers,
  updateCallNote
} from './tools';
import { activityTriggers, callActivity, meetingEventActivity } from './triggers/activity';
import { callEvents, callProcessed } from './triggers/calls';

export let provider = Slate.create({
  spec,
  tools: [
    listUsers,
    listTeams,
    listCalls,
    getCall,
    createCall,
    getPresignedUrl,
    listMeetingEvents,
    getMeetingEvent,
    createMeetingEvent,
    deleteMeetingEvent,
    launchMeetingAssistant,
    listCallNotes,
    getCallNote,
    updateCallNote
  ],
  triggerGroups: [callEvents, callActivity, meetingEventActivity],
  triggers: [callProcessed, ...activityTriggers]
});
