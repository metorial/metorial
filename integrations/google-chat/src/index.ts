import { createPublicHealthCheck, Slate } from 'slates';
import { googleChatChatAdapter } from './chat';
import { spec } from './spec';
import { tools } from './tools';
import { googleChatInteractionEvents } from './triggers/interactionEvents';

export let provider = Slate.create({
  spec,
  tools,
  adapters: [googleChatChatAdapter],
  triggerGroups: [googleChatInteractionEvents],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://chat.googleapis.com/v1/spaces',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Chat']
      }
    })
  }
});
