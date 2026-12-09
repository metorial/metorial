import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deprecatePackage,
  getDownloads,
  getPackage,
  getSecurityAdvisories,
  getUserProfile,
  manageDistTags,
  manageTokens,
  manageTrustedPublishers,
  searchPackages
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    getPackage,
    getSecurityAdvisories,
    searchPackages,
    getDownloads,
    manageDistTags,
    manageTokens,
    deprecatePackage,
    manageTrustedPublishers,
    getUserProfile
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://registry.npmjs.org/-/ping',
          expectStatus: [200],
          bodyIncludes: '{}'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://registry.npmjs.org/-/whoami',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.npmjs.org/api/v2/status.json'
      }
    })
  }
});
