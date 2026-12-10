import { createPublicHealthCheck, Slate } from '@slates/provider';
import { zoomChatAdapter } from './chat';
import { spec } from './spec';
import {
  createMeeting,
  createWebinar,
  deleteMeeting,
  deleteRecording,
  deleteWebinar,
  getMeeting,
  getMeetingInvitation,
  getMeetingParticipants,
  getMeetingRecordings,
  getMeetingReport,
  getUser,
  getUserSettings,
  getWebinar,
  listChatChannelMembers,
  listChatChannels,
  listChatThreadReplies,
  listMeetings,
  listRecordings,
  listUsers,
  listWebinars,
  manageChatMessages,
  manageMeetingPolls,
  manageMeetingRegistrants,
  reactToChatMessage,
  sendChatMessage,
  updateMeeting,
  updateWebinar
} from './tools';
import { zoomChatbotTriggerGroup } from './triggers';

export let provider = Slate.create({
  spec,
  adapters: [zoomChatAdapter],
  triggerGroups: [zoomChatbotTriggerGroup],
  tools: [
    createMeeting,
    getMeeting,
    listMeetings,
    updateMeeting,
    deleteMeeting,
    listUsers,
    getUser,
    getUserSettings,
    createWebinar,
    getWebinar,
    updateWebinar,
    deleteWebinar,
    listWebinars,
    listRecordings,
    getMeetingRecordings,
    sendChatMessage,
    manageChatMessages,
    listChatChannels,
    listChatChannelMembers,
    listChatThreadReplies,
    reactToChatMessage,
    getMeetingParticipants,
    manageMeetingRegistrants,
    manageMeetingPolls,
    getMeetingInvitation,
    deleteRecording,
    getMeetingReport
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.zoom.us/v2/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.zoom.us/api/v2/status.json'
      }
    })
  }
});
