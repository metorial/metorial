import { Slate } from 'slates';
import { spec } from './spec';
import {
  checkLinkStatusTool,
  findLinkIntersectTool,
  getAnchorTextTool,
  getApiQuotaTool,
  getFinalRedirectTool,
  getGlobalTopTool,
  getKeywordMetricsTool,
  getKeywordSuggestionsTool,
  getLinkingDomainsTool,
  getLinksTool,
  getRankingKeywordsTool,
  getSearchIntentTool,
  getSiteMetricsTool,
  getTopPagesTool,
  getUrlMetricsTool,
  getUsageAndIndexTool
} from './tools';
import { locationEvents, locationTriggers } from './triggers/location-events';

export let provider = Slate.create({
  spec,
  tools: [
    getUrlMetricsTool,
    getLinksTool,
    getAnchorTextTool,
    getLinkingDomainsTool,
    getTopPagesTool,
    getGlobalTopTool,
    getKeywordMetricsTool,
    getKeywordSuggestionsTool,
    getSearchIntentTool,
    getSiteMetricsTool,
    getRankingKeywordsTool,
    findLinkIntersectTool,
    checkLinkStatusTool,
    getUsageAndIndexTool,
    getApiQuotaTool,
    getFinalRedirectTool
  ],
  triggerGroups: [locationEvents],
  triggers: locationTriggers
});
