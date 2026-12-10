import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  crawlWebsite,
  extractContent,
  getResearch,
  getUsage,
  mapWebsite,
  research,
  webSearch
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    webSearch,
    extractContent,
    crawlWebsite,
    mapWebsite,
    research,
    getUsage,
    getResearch
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.tavily.com/search',
          expectStatus: [401],
          method: 'POST',
          body: '{}'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.tavily.com/api/v2/status.json'
      }
    })
  }
});
