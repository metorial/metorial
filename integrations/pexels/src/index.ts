import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  curatedPhotos,
  downloadPhoto,
  downloadVideo,
  getCollectionMedia,
  getPhoto,
  getVideo,
  listCollections,
  popularVideos,
  searchPhotos,
  searchVideos
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    searchPhotos,
    getPhoto,
    curatedPhotos,
    searchVideos,
    getVideo,
    popularVideos,
    listCollections,
    getCollectionMedia,
    downloadPhoto,
    downloadVideo
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.pexels.com/v1/curated',
          expectStatus: [401]
        }
      ]
    })
  }
});
