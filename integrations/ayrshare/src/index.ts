import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addFeed,
  createPost,
  createProfile,
  deleteComment,
  deleteFeed,
  deletePost,
  deleteProfile,
  generateHashtags,
  getComments,
  getCurrentUser,
  getFeeds,
  getMessages,
  getPostAnalytics,
  getPostHistory,
  getPostHistoryById,
  getProfiles,
  getReviews,
  getSocialAnalytics,
  postComment,
  retryPost,
  sendMessage,
  updatePost,
  uploadMedia,
  validatePost
} from './tools';
import {
  commentReceived,
  messageReceived,
  scheduledPostProcessed,
  socialEvents
} from './triggers/social-events';
export let provider = Slate.create({
  spec,
  tools: [
    createPost,
    deletePost,
    updatePost,
    getPostHistory,
    getPostAnalytics,
    getSocialAnalytics,
    getComments,
    getCurrentUser,
    getPostHistoryById,
    retryPost,
    postComment,
    deleteComment,
    sendMessage,
    getMessages,
    uploadMedia,
    generateHashtags,
    createProfile,
    getProfiles,
    deleteProfile,
    getReviews,
    validatePost,
    addFeed,
    getFeeds,
    deleteFeed
  ],
  triggerGroups: [socialEvents],
  triggers: [scheduledPostProcessed, messageReceived, commentReceived],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.ayrshare.com/api/user',
          expectStatus: [403]
        }
      ]
    })
  }
});
