import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createDevResource,
  deleteComment,
  deleteDevResource,
  exportImages,
  getComponents,
  getDevResources,
  getFile,
  getFileVersions,
  getImageFills,
  getStyles,
  getUser,
  getVariables,
  listComments,
  listProjectFiles,
  listTeamProjects,
  postComment,
  updateVariables
} from './tools';
import { fileVersionChanged, fileVersionEvents } from './triggers/file-version-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    getFile,
    exportImages,
    getImageFills,
    listComments,
    postComment,
    deleteComment,
    getFileVersions,
    listTeamProjects,
    listProjectFiles,
    getComponents,
    getStyles,
    getUser,
    getVariables,
    updateVariables,
    getDevResources,
    createDevResource,
    deleteDevResource
  ],
  triggerGroups: [fileVersionEvents],
  triggers: [fileVersionChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.figma.com/v1/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.figma.com/api/v2/status.json'
      }
    })
  }
});
