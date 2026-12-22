import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createFolder,
  deleteFile,
  downloadFile,
  fileRevisions,
  getAccountInfo,
  getFileMetadata,
  getTemporaryLink,
  getThumbnail,
  listFolder,
  manageFileRequest,
  manageSharedLink,
  manageUploadSession,
  moveOrCopy,
  searchFiles,
  shareFolder,
  uploadFile
} from './tools';
import { fileChanged, fileChanges } from './triggers/file-changes';
export let provider = Slate.create({
  spec,
  triggerGroups: [fileChanges],
  triggers: [fileChanged],
  tools: [
    listFolder,
    getFileMetadata,
    createFolder,
    moveOrCopy,
    deleteFile,
    uploadFile,
    downloadFile,
    searchFiles,
    getTemporaryLink,
    getThumbnail,
    manageUploadSession,
    manageSharedLink,
    shareFolder,
    manageFileRequest,
    getAccountInfo,
    fileRevisions
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.dropboxapi.com/2/users/get_current_account',
          expectStatus: [400],
          method: 'POST'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.dropbox.com/api/v2/status.json'
      }
    })
  }
});
