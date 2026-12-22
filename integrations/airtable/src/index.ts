import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createRecordsTool,
  deleteRecordsTool,
  getBaseSchemaTool,
  getRecordTool,
  listBasesTool,
  listRecordsTool,
  manageCommentTool,
  manageFieldTool,
  manageTableTool,
  updateRecordsTool,
  uploadAttachmentTool,
  upsertRecordsTool
} from './tools';
import { airtableTriggers, recordEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listRecordsTool,
    getRecordTool,
    createRecordsTool,
    updateRecordsTool,
    deleteRecordsTool,
    upsertRecordsTool,
    getBaseSchemaTool,
    manageTableTool,
    manageFieldTool,
    manageCommentTool,
    listBasesTool,
    uploadAttachmentTool
  ],
  triggerGroups: [recordEvents],
  triggers: airtableTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.airtable.com/v0/meta/whoami',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.airtable.com/api/v2/status.json'
      }
    })
  }
});
