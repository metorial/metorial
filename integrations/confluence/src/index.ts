import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  addComment,
  addLabels,
  createBlogPost,
  createPage,
  deleteAttachment,
  deleteBlogPost,
  deleteComment,
  deletePage,
  deletePageProperty,
  getAttachment,
  getAttachments,
  getBlogPost,
  getComments,
  getContentRestrictions,
  getContentVersions,
  getCurrentUser,
  getLabels,
  getPage,
  getPageChildren,
  getPageProperties,
  getSpace,
  listBlogPosts,
  listGroups,
  listPages,
  listSpaces,
  removeContentRestrictions,
  removeLabel,
  searchContent,
  setPageProperty,
  updateBlogPost,
  updateContentRestrictions,
  updatePage,
  uploadAttachment
} from './tools';
import { pageEvents, pageTriggers } from './triggers/page-events';

export let provider = Slate.create({
  spec,
  tools: [
    getPage,
    listPages,
    createPage,
    updatePage,
    deletePage,
    getPageChildren,
    listBlogPosts,
    getBlogPost,
    createBlogPost,
    updateBlogPost,
    deleteBlogPost,
    listSpaces,
    getSpace,
    getComments,
    addComment,
    deleteComment,
    searchContent,
    getLabels,
    addLabels,
    removeLabel,
    getContentRestrictions,
    updateContentRestrictions,
    removeContentRestrictions,
    getCurrentUser,
    listGroups,
    getAttachments,
    uploadAttachment,
    getAttachment,
    deleteAttachment,
    getContentVersions,
    getPageProperties,
    setPageProperty,
    deletePageProperty
  ],
  triggerGroups: [pageEvents],
  triggers: pageTriggers,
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
        url: 'https://confluence.status.atlassian.com/api/v2/status.json'
      }
    })
  }
});
