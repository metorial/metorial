import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createCategoryTool,
  createCommentTool,
  createPageTool,
  createPostTool,
  createTagTool,
  deleteCategoryTool,
  deleteCommentTool,
  deleteMediaTool,
  deletePageTool,
  deletePostTool,
  deleteTagTool,
  getCategoryTool,
  getCommentTool,
  getCurrentUserTool,
  getMediaTool,
  getPageTool,
  getPostTool,
  getSiteInfoTool,
  getSiteSettingsTool,
  getSiteStatsTool,
  getTagTool,
  listCategoriesTool,
  listCommentsTool,
  listMediaTool,
  listPagesTool,
  listPostsTool,
  listTagsTool,
  listUsersTool,
  moderateCommentTool,
  searchContentTool,
  updateCategoryTool,
  updateMediaTool,
  updatePageTool,
  updatePostTool,
  updateSiteSettingsTool,
  updateTagTool,
  uploadMediaTool
} from './tools';
import { postPublished, publishedPosts } from './triggers/published-posts';
export let provider = Slate.create({
  spec,
  tools: [
    listPostsTool,
    getPostTool,
    createPostTool,
    updatePostTool,
    deletePostTool,
    listPagesTool,
    getPageTool,
    createPageTool,
    updatePageTool,
    deletePageTool,
    listCommentsTool,
    getCommentTool,
    createCommentTool,
    moderateCommentTool,
    deleteCommentTool,
    uploadMediaTool,
    listMediaTool,
    getMediaTool,
    updateMediaTool,
    deleteMediaTool,
    listCategoriesTool,
    createCategoryTool,
    getCategoryTool,
    updateCategoryTool,
    deleteCategoryTool,
    listTagsTool,
    createTagTool,
    getTagTool,
    updateTagTool,
    deleteTagTool,
    listUsersTool,
    getCurrentUserTool,
    getSiteInfoTool,
    getSiteSettingsTool,
    updateSiteSettingsTool,
    getSiteStatsTool,
    searchContentTool
  ],
  triggerGroups: [publishedPosts],
  triggers: [postPublished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://public-api.wordpress.com/rest/v1.1/me',
          expectStatus: [403],
          bodyIncludes: 'authorization_required'
        }
      ]
    })
  }
});
