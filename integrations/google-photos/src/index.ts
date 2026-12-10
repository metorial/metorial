import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addAlbumEnrichment,
  createAlbum,
  createPickerSession,
  deletePickerSession,
  downloadMediaItem,
  getAlbum,
  getMediaItem,
  getPickerSession,
  listAlbums,
  listPickedMedia,
  manageAlbumMedia,
  searchMediaItems,
  updateAlbum,
  updateMediaItem,
  uploadMedia
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    listAlbums,
    getAlbum,
    createAlbum,
    updateAlbum,
    manageAlbumMedia,
    addAlbumEnrichment,
    getMediaItem,
    downloadMediaItem,
    searchMediaItems,
    updateMediaItem,
    uploadMedia,
    createPickerSession,
    getPickerSession,
    listPickedMedia,
    deletePickerSession
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://photoslibrary.googleapis.com/v1/albums',
          expectStatus: [401]
        }
      ]
    })
  }
});
