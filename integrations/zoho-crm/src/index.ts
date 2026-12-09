import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createRecord,
  deleteRecords,
  executeCoql,
  getModuleMetadata,
  getOrganization,
  getRecord,
  getRecords,
  getRelatedRecords,
  getUsers,
  manageAttachments,
  manageNotes,
  manageTags,
  searchRecords,
  sendEmail,
  updateRecord
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    getRecords,
    getRecord,
    createRecord,
    updateRecord,
    deleteRecords,
    searchRecords,
    executeCoql,
    getUsers,
    getModuleMetadata,
    manageAttachments,
    manageNotes,
    manageTags,
    getRelatedRecords,
    sendEmail,
    getOrganization
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://accounts.zoho.com/.well-known/openid-configuration',
          expectStatus: [200],
          bodyIncludes: 'issuer'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://www.zohoapis.com/crm/v6/org',
          expectStatus: [401],
          bodyIncludes: 'AUTHENTICATION_FAILURE'
        }
      ]
    })
  }
});
