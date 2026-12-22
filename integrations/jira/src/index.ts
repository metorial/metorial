import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  addCommentTool,
  createFilterTool,
  createIssueTool,
  createSprintTool,
  createVersionTool,
  deleteCommentTool,
  deleteFilterTool,
  deleteIssueLinkTool,
  deleteIssueTool,
  deleteVersionTool,
  deleteWorklogTool,
  getFilterTool,
  getIssueTool,
  getTransitionsTool,
  linkIssuesTool,
  listBoardsTool,
  listCommentsTool,
  listFavouriteFiltersTool,
  listIssueLinkTypesTool,
  listProjectsTool,
  listSitesTool,
  listSprintsTool,
  listVersionsTool,
  listWorklogsTool,
  logWorkTool,
  moveIssuesToSprintTool,
  searchIssuesTool,
  searchUsersTool,
  updateCommentTool,
  updateFilterTool,
  updateIssueTool,
  updateVersionTool,
  updateWorklogTool
} from './tools';
import { jiraEvents, jiraTriggers } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    createIssueTool,
    getIssueTool,
    updateIssueTool,
    deleteIssueTool,
    searchIssuesTool,
    addCommentTool,
    updateCommentTool,
    deleteCommentTool,
    listCommentsTool,
    logWorkTool,
    listWorklogsTool,
    updateWorklogTool,
    deleteWorklogTool,
    listProjectsTool,
    listSprintsTool,
    createSprintTool,
    moveIssuesToSprintTool,
    listBoardsTool,
    listVersionsTool,
    createVersionTool,
    updateVersionTool,
    deleteVersionTool,
    linkIssuesTool,
    listIssueLinkTypesTool,
    deleteIssueLinkTool,
    createFilterTool,
    getFilterTool,
    updateFilterTool,
    deleteFilterTool,
    listFavouriteFiltersTool,
    searchUsersTool,
    getTransitionsTool,
    listSitesTool
  ],
  triggerGroups: [jiraEvents],
  triggers: jiraTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.atlassian.com/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://jira-software.status.atlassian.com/api/v2/status.json'
      }
    })
  }
});
