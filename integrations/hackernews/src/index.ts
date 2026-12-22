import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getCommentTree,
  getItem,
  getMaxItemId,
  getUpdates,
  getUser,
  listStories,
  search
} from './tools';
import { itemMatched, keywordMatches } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [getItem, getUser, listStories, search, getCommentTree, getUpdates, getMaxItemId],
  triggerGroups: [keywordMatches],
  triggers: [itemMatched],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://hacker-news.firebaseio.com/v0/maxitem.json',
          expectStatus: [200]
        }
      ]
    })
  }
});
