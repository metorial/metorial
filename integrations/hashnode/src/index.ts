import { Slate } from 'slates';
import { spec } from './spec';
import {
  deletePost,
  getPost,
  getPublication,
  getUser,
  listPosts,
  listPublications,
  listStaticPages,
  manageComments,
  manageDraft,
  manageSeries,
  publishPost,
  searchPosts,
  subscribeNewsletter,
  updatePost
} from './tools';
import { posts, postTriggers } from './triggers/posts';
export let provider = Slate.create({
  spec,
  tools: [
    getPost,
    listPosts,
    listPublications,
    publishPost,
    updatePost,
    deletePost,
    manageDraft,
    getPublication,
    manageSeries,
    manageComments,
    getUser,
    searchPosts,
    listStaticPages,
    subscribeNewsletter
  ],
  triggerGroups: [posts],
  triggers: postTriggers
});

export { z } from 'zod';
