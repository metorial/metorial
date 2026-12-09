import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createPost,
  deleteDirectMessage,
  deletePost,
  getDirectMessages,
  getPost,
  getTimeline,
  getUser,
  manageBlockMute,
  manageBookmark,
  manageFollow,
  manageLike,
  manageList,
  manageReplyVisibility,
  manageRetweet,
  searchPosts,
  sendDirectMessage,
  uploadMedia
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    createPost,
    deletePost,
    getPost,
    searchPosts,
    getTimeline,
    getUser,
    manageLike,
    manageRetweet,
    manageBookmark,
    manageFollow,
    manageBlockMute,
    sendDirectMessage,
    deleteDirectMessage,
    getDirectMessages,
    manageList,
    manageReplyVisibility,
    uploadMedia
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.x.com/2/users/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
