import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  controlImage,
  editImage,
  generate3D,
  generateAudio,
  generateImage,
  getAccount,
  replaceBackground,
  upscaleImage
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    generateImage,
    editImage,
    upscaleImage,
    controlImage,
    replaceBackground,
    generateAudio,
    generate3D,
    getAccount
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.stability.ai/v1/user/account',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.stability.ai/api/v2/status.json'
      }
    })
  }
});
