import { Slate } from 'slates';
import { spec } from './spec';
import { discoverSources, searchArticles, topHeadlines } from './tools';
import { articleEvents, articlePublished } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [searchArticles, topHeadlines, discoverSources],
  triggerGroups: [articleEvents],
  triggers: [articlePublished]
});
