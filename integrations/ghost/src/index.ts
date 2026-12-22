import { Slate } from 'slates';
import { spec } from './spec';
import {
  browseMembers,
  browseNewsletters,
  browsePages,
  browsePosts,
  browseTags,
  browseTiers,
  browseUsers,
  exportContent,
  getCurrentContext,
  getResource,
  getSite,
  manageMember,
  manageNewsletter,
  manageOffer,
  managePage,
  managePost,
  manageTag,
  manageWebhook
} from './tools';
import { posts, postTriggers } from './triggers/posts';
export let provider = Slate.create({
  spec,
  triggerGroups: [posts],
  triggers: postTriggers,
  tools: [
    getCurrentContext,
    getResource,
    exportContent,
    browsePosts,
    managePost,
    browsePages,
    managePage,
    browseTags,
    manageTag,
    browseMembers,
    manageMember,
    browseNewsletters,
    manageNewsletter,
    browseTiers,
    manageOffer,
    browseUsers,
    getSite,
    manageWebhook
  ]
});
