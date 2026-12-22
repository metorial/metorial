import { Slate } from 'slates';
import { spec } from './spec';
import {
  createPost,
  deletePost,
  getPost,
  listAccounts,
  listPosts,
  manageSchedule,
  updatePost
} from './tools';
import { agentTriggers, events } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    createPost,
    getPost,
    listPosts,
    updatePost,
    deletePost,
    listAccounts,
    manageSchedule
  ],
  triggerGroups: [events],
  triggers: agentTriggers
});
