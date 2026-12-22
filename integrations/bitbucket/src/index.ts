import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  browseSourceTool,
  commentOnPullRequestTool,
  createCommitStatusTool,
  createPullRequestTool,
  createRepositoryTool,
  deleteRepositoryTool,
  forkRepositoryTool,
  getPullRequestTool,
  getRepositoryTool,
  listCommitsTool,
  listPullRequestCommentsTool,
  listPullRequestsTool,
  listRepositoriesTool,
  listWorkspaceMembersTool,
  manageBranchesTool,
  manageBranchRestrictionsTool,
  manageDefaultReviewersTool,
  managePipelinesTool,
  manageProjectsTool,
  managePullRequestTool,
  manageTagsTool,
  manageWebhooksTool,
  searchCodeTool,
  updateRepositoryTool
} from './tools';
import {
  pullRequestClosed,
  pullRequestOpened,
  repositoryEvents,
  repositoryPush
} from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listRepositoriesTool,
    getRepositoryTool,
    createRepositoryTool,
    updateRepositoryTool,
    deleteRepositoryTool,
    forkRepositoryTool,
    listPullRequestsTool,
    getPullRequestTool,
    createPullRequestTool,
    managePullRequestTool,
    commentOnPullRequestTool,
    listPullRequestCommentsTool,
    manageBranchesTool,
    manageTagsTool,
    listCommitsTool,
    managePipelinesTool,
    browseSourceTool,
    searchCodeTool,
    listWorkspaceMembersTool,
    manageProjectsTool,
    createCommitStatusTool,
    manageWebhooksTool,
    manageDefaultReviewersTool,
    manageBranchRestrictionsTool
  ],
  triggerGroups: [repositoryEvents],
  triggers: [repositoryPush, pullRequestOpened, pullRequestClosed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.bitbucket.org/2.0/repositories/atlassian?pagelen=1',
          expectStatus: [200],
          bodyIncludes: '"values"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.bitbucket.org/2.0/user',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://bitbucket.status.atlassian.com/api/v2/status.json'
      }
    })
  }
});
