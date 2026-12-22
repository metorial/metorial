import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  downloadFile,
  getDownloadUrl,
  getFileInfo,
  listFolderItems,
  listUsers,
  manageCollaboration,
  manageComments,
  manageFile,
  manageFolder,
  manageMetadata,
  manageSharedLink,
  manageSignRequest,
  manageTasks,
  manageWebLink,
  searchContent,
  uploadFile
} from './tools';
import { itemEvents, itemTrashed, itemUploaded } from './triggers/item-events';
export let provider = Slate.create({
  spec,
  triggerGroups: [itemEvents],
  triggers: [itemUploaded, itemTrashed],
  tools: [
    getFileInfo,
    uploadFile,
    downloadFile,
    manageFile,
    getDownloadUrl,
    listFolderItems,
    manageFolder,
    searchContent,
    manageCollaboration,
    manageSharedLink,
    manageComments,
    manageTasks,
    manageMetadata,
    manageSignRequest,
    listUsers,
    manageWebLink
  ].map((tool: any) => tool.build()),
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.box.com/2.0/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.box.com/api/v2/status.json'
      }
    })
  }
});
