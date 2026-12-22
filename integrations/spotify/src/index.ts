import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  controlPlayback,
  getAlbum,
  getArtist,
  getRecentlyPlayed,
  getTopItems,
  getTrack,
  getUserProfile,
  manageFollowing,
  manageLibrary,
  managePlaylist,
  searchCatalog
} from './tools';
import { historyEvents, trackPlayed } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    searchCatalog.build(),
    getArtist.build(),
    getAlbum.build(),
    getTrack.build(),
    managePlaylist.build(),
    controlPlayback.build(),
    manageLibrary.build(),
    getUserProfile.build(),
    getTopItems.build(),
    manageFollowing.build(),
    getRecentlyPlayed.build()
  ],
  triggerGroups: [historyEvents],
  triggers: [trackPlayed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://accounts.spotify.com/.well-known/openid-configuration',
          expectStatus: [200],
          bodyIncludes: 'issuer'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.spotify.com/v1/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
