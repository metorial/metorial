import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addMember,
  createMeeting,
  createSpace,
  createTeam,
  deleteMeeting,
  deleteMessage,
  deleteSpace,
  deleteTeam,
  downloadResourceFile,
  editMessage,
  getFileUrl,
  getMeeting,
  getMessage,
  getPersonDetails,
  getRecording,
  getSpace,
  listMeetings,
  listMemberships,
  listMessages,
  listPeople,
  listRecordings,
  listSpaces,
  listTeams,
  removeMember,
  sendMessage,
  updateMeeting,
  updateMember,
  updateSpace
} from './tools';
import { messageCreated, messageEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    downloadResourceFile,
    getFileUrl,
    sendMessage,
    getMessage,
    listMessages,
    editMessage,
    deleteMessage,
    createSpace,
    updateSpace,
    deleteSpace,
    getSpace,
    listSpaces,
    addMember,
    updateMember,
    removeMember,
    listMemberships,
    createMeeting,
    updateMeeting,
    deleteMeeting,
    getMeeting,
    listMeetings,
    listPeople,
    getPersonDetails,
    listRecordings,
    getRecording,
    listTeams,
    createTeam,
    deleteTeam
  ],
  triggerGroups: [messageEvents],
  triggers: [messageCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://webexapis.com/v1/people/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
