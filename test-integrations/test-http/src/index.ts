import { Slate } from 'slates';
import { spec } from './spec';
import { request } from './tools';

export let provider = Slate.create({
  spec,
  tools: [request],
  triggers: [],
  health: {
    check: async () => ({ status: 'healthy', message: 'Test HTTP credentials are valid.' }),
    publicCheck: async () => ({ status: 'healthy', message: 'Test HTTP is reachable.' })
  }
});
