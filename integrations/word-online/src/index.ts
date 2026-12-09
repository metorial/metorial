import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createFolder,
  createUploadSession,
  documentCheckinCheckout,
  documentPreview,
  documentVersions,
  downloadDocument,
  getDocument,
  listDocuments,
  listPermissions,
  manageDocument,
  removePermission,
  searchDocuments,
  shareDocument,
  uploadDocument
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    getDocument,
    listDocuments,
    searchDocuments,
    uploadDocument,
    createUploadSession,
    downloadDocument,
    manageDocument,
    shareDocument,
    listPermissions,
    removePermission,
    documentVersions,
    documentCheckinCheckout,
    documentPreview,
    createFolder
  ],
  triggers: [],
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
