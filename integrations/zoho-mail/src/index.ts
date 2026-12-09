import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getAccountInfo,
  getEmail,
  listEmails,
  manageBookmarks,
  manageFolders,
  manageLabels,
  manageNotes,
  manageOrganization,
  manageTasks,
  searchEmails,
  sendEmail,
  updateEmail
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    sendEmail,
    listEmails,
    getEmail,
    searchEmails,
    updateEmail,
    manageFolders,
    manageLabels,
    manageTasks,
    manageNotes,
    manageBookmarks,
    getAccountInfo,
    manageOrganization
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://accounts.zoho.com/.well-known/openid-configuration',
          expectStatus: [200]
        }
      ]
    })
  }
});
