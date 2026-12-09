import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import { provideValidationFeedback, validateAddress } from './tools';

export let provider = Slate.create({
  spec,
  tools: [validateAddress, provideValidationFeedback],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://addressvalidation.googleapis.com/v1:validateAddress',
          expectStatus: [403],
          method: 'POST',
          body: '{}'
        }
      ]
    })
  }
});
