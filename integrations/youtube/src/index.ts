import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  deleteVideo,
  downloadCaption,
  getChannel,
  getVideo,
  getVideoRating,
  listActivities,
  listCaptions,
  listComments,
  listMetadata,
  listPlaylists,
  listVideos,
  manageComments,
  managePlaylist,
  managePlaylistItems,
  manageSubscriptions,
  rateVideo,
  searchContent,
  setThumbnail,
  updateChannel,
  updateVideo,
  uploadVideo
} from './tools';
import { newVideo, uploadActivities } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    searchContent,
    listVideos,
    getVideo,
    getVideoRating,
    uploadVideo,
    updateVideo,
    deleteVideo,
    rateVideo,
    getChannel,
    updateChannel,
    managePlaylist,
    listPlaylists,
    listMetadata,
    managePlaylistItems,
    manageComments,
    listComments,
    manageSubscriptions,
    listCaptions,
    downloadCaption,
    setThumbnail,
    listActivities
  ],
  triggerGroups: [uploadActivities],
  triggers: [newVideo],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.googleapis.com/youtube/v3/videos?part=id',
          expectStatus: [403]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['YouTube']
      }
    })
  }
});
