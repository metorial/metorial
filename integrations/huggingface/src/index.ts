import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addCollectionItemTool,
  chatCompletionTool,
  commentOnDiscussionTool,
  controlSpaceTool,
  createCollectionTool,
  createDiscussionTool,
  createRepositoryTool,
  deleteCollectionTool,
  deleteFileTool,
  deleteRepositoryTool,
  duplicateRepositoryTool,
  featureExtractionTool,
  getCollectionTool,
  getDiscussionTool,
  getFileContentTool,
  getRepositoryInfoTool,
  getSpaceRuntimeTool,
  getUserInfoTool,
  listCollectionsTool,
  listDiscussionsTool,
  listRepoFilesTool,
  listRepoRefsTool,
  manageSpaceSecretsTool,
  manageSpaceVariablesTool,
  removeCollectionItemTool,
  runInferenceTool,
  searchDatasetsTool,
  searchModelsTool,
  searchSpacesTool,
  textGenerationTool,
  textToImageTool,
  updateCollectionTool,
  updateDiscussionStatusTool,
  updateRepositoryVisibilityTool,
  uploadFileTool
} from './tools';
import {
  discussionChanged,
  discussionCommentChanged,
  hubEvents,
  repositoryContentChanged
} from './triggers/hub-events';
export let provider = Slate.create({
  spec,
  tools: [
    searchModelsTool,
    searchDatasetsTool,
    searchSpacesTool,
    createRepositoryTool,
    deleteRepositoryTool,
    duplicateRepositoryTool,
    getRepositoryInfoTool,
    updateRepositoryVisibilityTool,
    listRepoRefsTool,
    listRepoFilesTool,
    getFileContentTool,
    uploadFileTool,
    deleteFileTool,
    listDiscussionsTool,
    getDiscussionTool,
    createDiscussionTool,
    commentOnDiscussionTool,
    updateDiscussionStatusTool,
    getCollectionTool,
    listCollectionsTool,
    createCollectionTool,
    updateCollectionTool,
    deleteCollectionTool,
    addCollectionItemTool,
    removeCollectionItemTool,
    getSpaceRuntimeTool,
    controlSpaceTool,
    manageSpaceSecretsTool,
    manageSpaceVariablesTool,
    chatCompletionTool,
    textGenerationTool,
    featureExtractionTool,
    textToImageTool,
    runInferenceTool,
    getUserInfoTool
  ],
  triggerGroups: [hubEvents],
  triggers: [repositoryContentChanged, discussionChanged, discussionCommentChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://huggingface.co/api/models?limit=1',
          expectStatus: [200]
        },
        {
          name: 'unauthenticated_request',
          url: 'https://huggingface.co/api/whoami-v2',
          expectStatus: [401]
        }
      ]
    })
  }
});
