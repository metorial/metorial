import { Slate } from 'slates';
import { spec } from './spec';
import {
  getMeetingDetails,
  getSummary,
  getTranscript,
  listMeetings,
  listMeetingTypes,
  listTeamMembers,
  listTeams
} from './tools';
import { meetingContentReady, meetingEvents } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listMeetings,
    getMeetingDetails,
    getTranscript,
    getSummary,
    listTeams,
    listMeetingTypes,
    listTeamMembers
  ],
  triggerGroups: [meetingEvents],
  triggers: [meetingContentReady]
});
