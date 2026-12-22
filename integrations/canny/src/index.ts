import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  changePostStatusTool,
  createChangelogEntryTool,
  createCommentTool,
  createOrUpdateUserTool,
  createPostTool,
  createVoteTool,
  deleteCommentTool,
  deleteCompanyTool,
  deletePostTool,
  deleteUserTool,
  deleteVoteTool,
  enqueueAutopilotFeedbackTool,
  listBoardsTool,
  listChangelogEntriesTool,
  listCommentsTool,
  listCompaniesTool,
  listOpportunitiesTool,
  listPostsTool,
  listStatusChangesTool,
  listUsersTool,
  listVotesTool,
  manageCategoriesTool,
  managePostOrganizationTool,
  manageTagsTool,
  removeUserFromCompanyTool,
  retrieveBoardTool,
  retrieveCommentTool,
  retrievePostTool,
  retrieveUserTool,
  updateCompanyTool,
  updatePostTool
} from './tools';
import { postChanged, postEvents } from './triggers/post-events';

export let provider = Slate.create({
  spec,
  tools: [
    listBoardsTool,
    retrieveBoardTool,
    createPostTool,
    retrievePostTool,
    listPostsTool,
    updatePostTool,
    deletePostTool,
    changePostStatusTool,
    managePostOrganizationTool,
    createCommentTool,
    retrieveCommentTool,
    listCommentsTool,
    deleteCommentTool,
    createVoteTool,
    listVotesTool,
    deleteVoteTool,
    createOrUpdateUserTool,
    retrieveUserTool,
    listUsersTool,
    deleteUserTool,
    removeUserFromCompanyTool,
    listCompaniesTool,
    updateCompanyTool,
    deleteCompanyTool,
    manageCategoriesTool,
    manageTagsTool,
    createChangelogEntryTool,
    listChangelogEntriesTool,
    listStatusChangesTool,
    enqueueAutopilotFeedbackTool,
    listOpportunitiesTool
  ],
  triggerGroups: [postEvents],
  triggers: [postChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://canny.io/api/v1/boards/list',
          expectStatus: [400],
          method: 'POST',
          body: '{}',
          bodyIncludes: 'invalid api key'
        }
      ]
    })
  }
});
