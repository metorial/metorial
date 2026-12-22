import { Slate } from 'slates';
import { spec } from './spec';
import {
  getAccountBalanceTool,
  getCampaignStatsTool,
  hlrLookupTool,
  initiateCallTool,
  listCallsTool,
  listCampaignsTool,
  listSmsTool,
  listUserCallerIdGroupsTool,
  listUsersTool,
  manageCampaignTool,
  manageContactsTool,
  sendSmsTool
} from './tools';
import { callCompleted, callEvents } from './triggers/calls';
import { smsEvents, smsReceived } from './triggers/sms';
export let provider = Slate.create({
  spec,
  tools: [
    initiateCallTool,
    sendSmsTool,
    listSmsTool,
    listCallsTool,
    getAccountBalanceTool,
    getCampaignStatsTool,
    hlrLookupTool,
    listUsersTool,
    listUserCallerIdGroupsTool,
    listCampaignsTool,
    manageCampaignTool,
    manageContactsTool
  ],
  triggerGroups: [smsEvents, callEvents],
  triggers: [smsReceived, callCompleted]
});
