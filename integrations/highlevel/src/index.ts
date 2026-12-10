import { createPublicHealthCheck, Slate } from 'slates';
import { toolCategories } from './categories';
import { spec } from './spec';
import { tools } from './tools';

export const provider = Slate.create({
  spec,
  tools,
  toolCategories,
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://services.leadconnectorhq.com/users/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
