import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  discoverQueryTool,
  getEventTool,
  getIssueTool,
  getOrganizationTool,
  listIssuesTool,
  listIssueViewsTool,
  listMembersTool,
  listProjectsTool,
  listTeamsTool,
  manageAlertRuleTool,
  manageIssueCommentTool,
  manageMonitorTool,
  manageProjectTool,
  manageReleaseTool,
  manageTeamTool,
  updateIssueTool
} from './tools';
import { eventCreated, projectServiceHookEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listIssuesTool,
    listIssueViewsTool,
    getIssueTool,
    updateIssueTool,
    listProjectsTool,
    manageProjectTool,
    listTeamsTool,
    manageTeamTool,
    manageReleaseTool,
    manageAlertRuleTool,
    manageMonitorTool,
    discoverQueryTool,
    getEventTool,
    manageIssueCommentTool,
    getOrganizationTool,
    listMembersTool
  ],
  triggerGroups: [projectServiceHookEvents],
  triggers: [eventCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://sentry.io/api/0/',
          expectStatus: [200],
          bodyIncludes: '"version":"0"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://sentry.io/api/0/organizations/',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.sentry.io/api/v2/status.json'
      }
    })
  }
});
