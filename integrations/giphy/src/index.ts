import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  animatedEmoji,
  createRandomId,
  getGifs,
  randomGif,
  registerAction,
  searchChannels,
  searchGifs,
  searchSuggestions,
  translateToGif,
  trendingContent,
  uploadGif
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    searchGifs,
    trendingContent,
    translateToGif,
    randomGif,
    getGifs,
    animatedEmoji,
    createRandomId,
    registerAction,
    searchSuggestions,
    uploadGif,
    searchChannels
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.giphy.com/v1/gifs/trending',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.giphy.com/api/v2/status.json'
      }
    })
  }
});
