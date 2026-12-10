import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import { createPost, getProfile, initializeImageUpload } from './tools';

export let provider = Slate.create({
  spec,
  tools: [getProfile, createPost, initializeImageUpload],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.linkedin.com/v2/userinfo',
          expectStatus: [401]
        }
      ]
    })
  }
});
