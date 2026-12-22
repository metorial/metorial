import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getEmailLog,
  getEmailStats,
  getSandboxMessage,
  listAccounts,
  listContacts,
  listEmailLogs,
  listSandboxInboxes,
  listSandboxMessages,
  listSandboxProjects,
  manageContact,
  manageContactList,
  manageSendingDomain,
  manageSuppressions,
  sendBulkEmail,
  sendTransactionalEmail
} from './tools';
import { sendingEvents, sendingTriggers } from './triggers/sending';

export let provider = Slate.create({
  spec,
  tools: [
    sendTransactionalEmail,
    sendBulkEmail,
    manageContact,
    manageContactList,
    listSandboxMessages,
    getSandboxMessage,
    listSandboxProjects,
    manageSendingDomain,
    manageSuppressions,
    getEmailStats,
    listEmailLogs,
    getEmailLog,
    listAccounts,
    listContacts,
    listSandboxInboxes
  ],
  triggerGroups: [sendingEvents],
  triggers: sendingTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://mailtrap.io/api/accounts',
          expectStatus: [401]
        }
      ]
    })
  }
});
