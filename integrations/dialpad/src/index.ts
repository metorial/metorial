import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getCompanyTool,
  getResourceTool,
  getUserTool,
  initiateCallTool,
  listCallCentersTool,
  listCallsTool,
  listContactsTool,
  listOfficesTool,
  listResourcesTool,
  listUsersTool,
  manageBlockedNumberTool,
  manageCallCenterTool,
  manageCallTool,
  manageContactTool,
  managePhoneNumberTool,
  manageUserTool,
  sendSmsTool
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    listUsersTool,
    getUserTool,
    manageUserTool,
    listContactsTool,
    manageContactTool,
    sendSmsTool,
    initiateCallTool,
    listCallsTool,
    manageCallTool,
    listCallCentersTool,
    manageCallCenterTool,
    managePhoneNumberTool,
    listOfficesTool,
    manageBlockedNumberTool,
    getCompanyTool,
    getResourceTool,
    listResourcesTool
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://dialpad.com/api/v2/users',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.dialpad.com/api/v2/status.json'
      }
    })
  }
});
