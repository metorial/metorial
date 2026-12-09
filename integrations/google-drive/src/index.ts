import { createPublicHealthCheck, Slate } from 'slates';
import { filesOptionList } from './option-lists';
import { spec } from './spec';
import {
  copyFileTool,
  createCommentTool,
  createFileTool,
  createSharedDriveTool,
  deleteCommentTool,
  deleteFileTool,
  deleteSharedDriveTool,
  downloadFileTool,
  exportFileTool,
  getAboutTool,
  getDriveAppTool,
  getDriveLabelTool,
  getFileTool,
  listChangesTool,
  listCommentsTool,
  listDriveAppsTool,
  listDriveLabelsTool,
  listPermissionsTool,
  listRevisionsTool,
  listSharedDrivesTool,
  removePermissionTool,
  replyToCommentTool,
  searchFilesTool,
  shareFileTool,
  updateCommentTool,
  updateFileTool,
  updatePermissionTool,
  updateSharedDriveTool,
  uploadFileTool
} from './tools';
import { driveFolderEvents, fileAddedToFolder, fileUpdated } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    searchFilesTool,
    getFileTool,
    createFileTool,
    uploadFileTool,
    downloadFileTool,
    exportFileTool,
    getAboutTool,
    updateFileTool,
    copyFileTool,
    deleteFileTool,
    listPermissionsTool,
    shareFileTool,
    updatePermissionTool,
    removePermissionTool,
    listCommentsTool,
    createCommentTool,
    replyToCommentTool,
    updateCommentTool,
    deleteCommentTool,
    listRevisionsTool,
    listSharedDrivesTool,
    createSharedDriveTool,
    updateSharedDriveTool,
    deleteSharedDriveTool,
    listChangesTool,
    listDriveAppsTool,
    getDriveAppTool,
    listDriveLabelsTool,
    getDriveLabelTool
  ],
  triggerGroups: [driveFolderEvents],
  triggers: [fileAddedToFolder, fileUpdated],
  optionLists: [filesOptionList],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.googleapis.com/drive/v3/about',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Drive']
      }
    })
  }
});
