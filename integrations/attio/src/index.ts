import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addListEntryTool,
  createCommentTool,
  createNoteTool,
  createRecordTool,
  createTaskTool,
  deleteCommentTool,
  deleteListEntryTool,
  deleteNoteTool,
  deleteRecordTool,
  deleteTaskTool,
  getListsTool,
  getRecordTool,
  getThreadTool,
  listAttributesTool,
  listNotesTool,
  listObjectsTool,
  listTasksTool,
  listWorkspaceMembersTool,
  queryListEntriesTool,
  queryRecordsTool,
  searchRecordsTool,
  updateListEntryTool,
  updateRecordTool,
  updateTaskTool
} from './tools';
import { recordEvents, recordTriggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    getRecordTool,
    createRecordTool,
    updateRecordTool,
    deleteRecordTool,
    queryRecordsTool,
    searchRecordsTool,
    listObjectsTool,
    listAttributesTool,
    getListsTool,
    addListEntryTool,
    updateListEntryTool,
    deleteListEntryTool,
    queryListEntriesTool,
    listNotesTool,
    createNoteTool,
    deleteNoteTool,
    listTasksTool,
    createTaskTool,
    updateTaskTool,
    deleteTaskTool,
    createCommentTool,
    getThreadTool,
    deleteCommentTool,
    listWorkspaceMembersTool
  ],
  triggerGroups: [recordEvents],
  triggers: recordTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.attio.com/v2/self',
          expectStatus: [400, 401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.attio.com/api/v2/status.json'
      }
    })
  }
});
