import { Slate } from 'slates';
import { spec } from './spec';
import {
  batchUploadContactsTool,
  manageNewsletterTool,
  manageProductTool,
  sendCustomEventTool,
  unsubscribeContactTool,
  upsertCartTool,
  upsertCustomerTool,
  upsertOrderTool
} from './tools';
import { engagement, engagementTriggers } from './triggers/engagement';
export let provider = Slate.create({
  spec,
  tools: [
    upsertCustomerTool,
    upsertOrderTool,
    manageProductTool,
    upsertCartTool,
    manageNewsletterTool,
    sendCustomEventTool,
    unsubscribeContactTool,
    batchUploadContactsTool
  ],
  triggerGroups: [engagement],
  triggers: engagementTriggers
});
