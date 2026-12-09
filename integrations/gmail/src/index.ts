import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteMessagesPermanently,
  deleteThreadPermanently,
  forwardMessage,
  getAttachment,
  getGoogleContact,
  getMessage,
  getProfile,
  importMessage,
  insertMessage,
  listGoogleContacts,
  manageDraft,
  manageLabels,
  manageSettings,
  manageThread,
  modifyMessage,
  searchGoogleContacts,
  searchMessages,
  sendEmail
} from './tools';
import { emailReceived, mailboxEvents } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    sendEmail.build(),
    forwardMessage.build(),
    searchMessages.build(),
    getMessage.build(),
    getProfile.build(),
    modifyMessage.build(),
    deleteMessagesPermanently.build(),
    manageDraft.build(),
    manageLabels.build(),
    manageThread.build(),
    deleteThreadPermanently.build(),
    manageSettings.build(),
    getAttachment.build(),
    listGoogleContacts,
    searchGoogleContacts,
    getGoogleContact,
    importMessage.build(),
    insertMessage.build()
  ],
  triggerGroups: [mailboxEvents],
  triggers: [emailReceived],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Gmail']
      }
    })
  }
});
