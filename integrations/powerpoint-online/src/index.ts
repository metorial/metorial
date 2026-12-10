import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createFolder,
  deletePresentation,
  downloadPresentation,
  getPresentation,
  getThumbnails,
  listFiles,
  managePermissions,
  moveCopyFile,
  searchPresentations,
  shareFile,
  updateFileMetadata,
  uploadPresentation,
  versionHistory
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    getPresentation,
    listFiles,
    uploadPresentation,
    downloadPresentation,
    deletePresentation,
    moveCopyFile,
    updateFileMetadata,
    shareFile,
    managePermissions,
    searchPresentations,
    versionHistory,
    getThumbnails,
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
