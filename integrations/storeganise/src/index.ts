import { Slate } from 'slates';
import { spec } from './spec';
import {
  createInvoiceTool,
  createUserTool,
  getInvoiceTool,
  getSettingsTool,
  getSiteTool,
  getUnitRentalTool,
  getUnitTool,
  getUserTool,
  listInvoicesTool,
  listSitesTool,
  listUnitRentalsTool,
  listUnitsTool,
  listUsersTool,
  manageInvoiceTool,
  manageLeadTool,
  manageMoveInTool,
  manageMoveOutTool,
  manageValetOrderTool,
  updateUserTool
} from './tools';
import { activity, activityTriggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listSitesTool,
    getSiteTool,
    listUnitsTool,
    getUnitTool,
    listUsersTool,
    getUserTool,
    createUserTool,
    updateUserTool,
    listInvoicesTool,
    getInvoiceTool,
    createInvoiceTool,
    manageInvoiceTool,
    listUnitRentalsTool,
    getUnitRentalTool,
    manageMoveInTool,
    manageMoveOutTool,
    manageValetOrderTool,
    manageLeadTool,
    getSettingsTool
  ],
  triggerGroups: [activity],
  triggers: activityTriggers
});
