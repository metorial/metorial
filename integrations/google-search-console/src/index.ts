import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  inspectUrl,
  listSites,
  manageSite,
  manageSitemap,
  querySearchAnalytics
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [querySearchAnalytics, listSites, manageSite, manageSitemap, inspectUrl],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://searchconsole.googleapis.com/webmasters/v3/sites',
          expectStatus: [401]
        }
      ]
    })
  }
});
