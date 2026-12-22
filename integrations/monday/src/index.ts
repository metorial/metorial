import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  clearItemUpdatesTool,
  createBoardTool,
  createColumnTool,
  createFolderTool,
  createGroupTool,
  createItemTool,
  createSubitemTool,
  createUpdateTool,
  createWebhookTool,
  createWorkspaceTool,
  deleteColumnTool,
  deleteFolderTool,
  deleteUpdateTool,
  deleteWebhookTool,
  duplicateBoardTool,
  duplicateItemTool,
  editUpdateTool,
  getActivityLogsTool,
  listBoardsTool,
  listColumnsTool,
  listFoldersTool,
  listGroupsTool,
  listItemsTool,
  listTagsTool,
  listTeamsTool,
  listUpdatesTool,
  listUsersTool,
  listWebhooksTool,
  listWorkspacesTool,
  moveBoardTool,
  moveItemTool,
  pinUpdateTool,
  reactToUpdateTool,
  sendNotificationTool,
  setItemDescriptionTool,
  updateBoardTool,
  updateColumnMetadataTool,
  updateFolderTool,
  updateGroupTool,
  updateItemTool,
  updateWorkspaceTool
} from './tools';
import { activityTriggers, boardActivity } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listBoardsTool,
    createBoardTool,
    updateBoardTool,
    duplicateBoardTool,
    moveBoardTool,
    listItemsTool,
    createItemTool,
    updateItemTool,
    duplicateItemTool,
    moveItemTool,
    setItemDescriptionTool,
    createSubitemTool,
    listGroupsTool,
    createGroupTool,
    updateGroupTool,
    listColumnsTool,
    createColumnTool,
    updateColumnMetadataTool,
    deleteColumnTool,
    listUpdatesTool,
    createUpdateTool,
    editUpdateTool,
    reactToUpdateTool,
    pinUpdateTool,
    clearItemUpdatesTool,
    deleteUpdateTool,
    listUsersTool,
    listTeamsTool,
    listWorkspacesTool,
    createWorkspaceTool,
    updateWorkspaceTool,
    listFoldersTool,
    createFolderTool,
    updateFolderTool,
    deleteFolderTool,
    listWebhooksTool,
    createWebhookTool,
    deleteWebhookTool,
    sendNotificationTool,
    listTagsTool,
    getActivityLogsTool
  ],
  triggerGroups: [boardActivity],
  triggers: activityTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.monday.com/v2',
          expectStatus: [401],
          method: 'POST',
          body: '{"query":"{ me { id } }"}'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.monday.com/api/v2/status.json'
      }
    })
  }
});
