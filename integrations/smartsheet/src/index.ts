import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addRows,
  addUser,
  createSheet,
  createUpdateRequest,
  createWorkspace,
  deleteRows,
  deleteSheet,
  deleteWorkspace,
  getCurrentUser,
  getRow,
  getSheet,
  getWorkspace,
  listDashboards,
  listReports,
  listSheets,
  listUsers,
  listWorkspaces,
  manageColumns,
  manageDiscussions,
  manageFolders,
  search,
  sendSheetEmail,
  shareResource,
  updateRows,
  updateSheet
} from './tools';
import { sheetCreated, sheetEvents, sheetUpdated } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listSheets,
    getSheet,
    getRow,
    createSheet,
    updateSheet,
    deleteSheet,
    addRows,
    updateRows,
    deleteRows,
    manageColumns,
    listWorkspaces,
    getWorkspace,
    createWorkspace,
    deleteWorkspace,
    manageFolders,
    shareResource,
    search,
    manageDiscussions,
    listUsers,
    getCurrentUser,
    addUser,
    sendSheetEmail,
    listReports,
    listDashboards,
    createUpdateRequest
  ],
  triggerGroups: [sheetEvents],
  triggers: [sheetCreated, sheetUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.smartsheet.com/2.0/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.smartsheet.com/api/v2/status.json'
      }
    })
  }
});
