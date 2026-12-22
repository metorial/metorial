import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelEventTool,
  createEventTool,
  getEventTool,
  getUserTool,
  listEventsTool,
  listLinkSlotsTool,
  listLinksTool,
  listTimeZonesTool,
  listWorkflowsTool,
  manageLinkTool
} from './tools';
import { eventTriggers } from './triggers/events';
import { events } from './triggers/events-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    listEventsTool,
    getEventTool,
    createEventTool,
    cancelEventTool,
    listLinkSlotsTool,
    listLinksTool,
    manageLinkTool,
    getUserTool,
    listWorkflowsTool,
    listTimeZonesTool
  ],
  triggerGroups: [events],
  triggers: eventTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.savvycal.com/v1/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
