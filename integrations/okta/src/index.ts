import { Slate } from 'slates';
import { spec } from './spec';
import {
  createUserTool,
  getUserTool,
  listApplicationsTool,
  listGroupsTool,
  listPoliciesTool,
  listUsersTool,
  manageAppAssignmentTool,
  manageEventHookTool,
  manageGroupMembershipTool,
  manageGroupTool,
  manageUserFactorsTool,
  querySystemLogTool,
  updateUserTool,
  userLifecycleTool
} from './tools';
import { lifecycleTriggers, systemLogLifecycle } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listUsersTool,
    getUserTool,
    createUserTool,
    updateUserTool,
    userLifecycleTool,
    listGroupsTool,
    manageGroupTool,
    manageGroupMembershipTool,
    listApplicationsTool,
    manageAppAssignmentTool,
    manageEventHookTool,
    querySystemLogTool,
    listPoliciesTool,
    manageUserFactorsTool
  ],
  triggerGroups: [systemLogLifecycle],
  triggers: lifecycleTriggers
});
