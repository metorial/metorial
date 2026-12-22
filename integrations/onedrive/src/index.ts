import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  copyItemTool,
  createFolderTool,
  createUploadSessionTool,
  deleteItemTool,
  downloadFileTool,
  getItemTool,
  listDrivesTool,
  listItemsTool,
  managePermissionsTool,
  moveRenameItemTool,
  searchFilesTool,
  shareItemTool,
  uploadFileTool
} from './tools';
import { driveEvents, driveItemChanged, driveItemDeleted } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listDrivesTool,
    listItemsTool,
    getItemTool,
    uploadFileTool,
    createUploadSessionTool,
    downloadFileTool,
    createFolderTool,
    copyItemTool,
    moveRenameItemTool,
    deleteItemTool,
    searchFilesTool,
    shareItemTool,
    managePermissionsTool
  ],
  triggerGroups: [driveEvents],
  triggers: [driveItemChanged, driveItemDeleted],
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
