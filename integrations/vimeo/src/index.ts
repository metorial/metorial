import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addCommentTool,
  createChannelTool,
  createFolderTool,
  createShowcaseTool,
  deleteChannelTool,
  deleteFolderTool,
  deleteShowcaseTool,
  deleteVideoTool,
  downloadVideoTool,
  editShowcaseTool,
  editVideoTool,
  getChannelTool,
  getFolderTool,
  getShowcaseTool,
  getShowcaseVideosTool,
  getUserTool,
  getVideoTool,
  likeVideoTool,
  listCategoriesTool,
  listCategoryVideosTool,
  listChannelsTool,
  listChannelVideosTool,
  listCommentsTool,
  listFoldersTool,
  listFolderVideosTool,
  listLikedVideosTool,
  listShowcasesTool,
  listVideosTool,
  manageChannelVideoTool,
  manageFolderVideoTool,
  manageShowcaseVideoTool,
  renewVideoFile,
  searchVideosTool
} from './tools';
import {
  transcoding,
  videoTranscodeCompleted,
  videoTranscodeFailed
} from './triggers/transcodes';

export let provider = Slate.create({
  spec,
  tools: [
    getVideoTool,
    listVideosTool,
    searchVideosTool,
    editVideoTool,
    deleteVideoTool,
    listCommentsTool,
    addCommentTool,
    getUserTool,
    listLikedVideosTool,
    likeVideoTool,
    listShowcasesTool,
    createShowcaseTool,
    editShowcaseTool,
    deleteShowcaseTool,
    getShowcaseVideosTool,
    manageShowcaseVideoTool,
    listFoldersTool,
    createFolderTool,
    deleteFolderTool,
    listFolderVideosTool,
    manageFolderVideoTool,
    listChannelsTool,
    getChannelTool,
    createChannelTool,
    deleteChannelTool,
    listChannelVideosTool,
    manageChannelVideoTool,
    listCategoriesTool,
    listCategoryVideosTool,
    getFolderTool,
    getShowcaseTool,
    downloadVideoTool,
    renewVideoFile
  ],
  triggerGroups: [transcoding],
  triggers: [videoTranscodeCompleted, videoTranscodeFailed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.vimeo.com/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.vimeo.com/api/v2/status.json'
      }
    })
  }
});
