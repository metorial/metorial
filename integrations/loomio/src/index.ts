import { Slate } from 'slates';
import { spec } from './spec';
import {
  createComment,
  createDiscussion,
  createPoll,
  getDiscussion,
  getPoll,
  listDiscussions,
  listGroups,
  listPolls,
  manageMemberships,
  updateDiscussion
} from './tools';
import { discussionCreated, groupActivity, pollCreated } from './triggers/group-activity';

export let provider = Slate.create({
  spec,
  tools: [
    createComment,
    createDiscussion,
    getDiscussion,
    listDiscussions,
    listGroups,
    createPoll,
    getPoll,
    listPolls,
    manageMemberships,
    updateDiscussion
  ],
  triggerGroups: [groupActivity],
  triggers: [discussionCreated, pollCreated]
});
