import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addAttachment,
  createContact,
  createDraft,
  createEvent,
  createTask,
  downloadAttachment,
  findMeetingTimes,
  getContact,
  getEvent,
  getMessage,
  getMyProfile,
  listAttachments,
  listCalendars,
  listContacts,
  listEvents,
  listMailFolders,
  listMessages,
  listTaskLists,
  listTasks,
  manageContact,
  manageEvent,
  manageMessage,
  manageTask,
  sendMessage
} from './tools';
import { inboxEvents, inboxMessageChanged, inboxMessageRemoved } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    sendMessage,
    getMyProfile,
    listMessages,
    getMessage,
    manageMessage,
    createDraft,
    listAttachments,
    downloadAttachment,
    addAttachment,
    listMailFolders,
    listEvents,
    getEvent,
    createEvent,
    manageEvent,
    findMeetingTimes,
    listCalendars,
    listContacts,
    getContact,
    createContact,
    manageContact,
    listTaskLists,
    listTasks,
    createTask,
    manageTask
  ],
  triggerGroups: [inboxEvents],
  triggers: [inboxMessageChanged, inboxMessageRemoved],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://graph.microsoft.com/v1.0/me',
          expectStatus: [401],
          bodyIncludes: 'InvalidAuthenticationToken'
        },
        {
          name: 'identity_service',
          url: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
          expectStatus: [200],
          bodyIncludes: '"keys"'
        }
      ]
    })
  }
});
