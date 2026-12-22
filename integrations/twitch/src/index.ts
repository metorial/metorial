import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  downloadClip,
  getChannelInfo,
  getFollowersSubscribers,
  getStreams,
  getUserInfo,
  getVideos,
  manageChannelPoints,
  manageChatSettings,
  manageClips,
  manageModeration,
  managePolls,
  managePredictions,
  manageRaids,
  manageRoles,
  search,
  sendChatMessage,
  sendShoutout,
  startCommercial,
  updateChannel
} from './tools';
import { streamEvents, streamOffline, streamOnline } from './triggers/streams';
export let provider = Slate.create({
  spec,
  tools: [
    getUserInfo,
    getChannelInfo,
    updateChannel,
    getStreams,
    sendChatMessage,
    manageModeration,
    getFollowersSubscribers,
    manageClips,
    managePolls,
    managePredictions,
    manageChannelPoints,
    manageChatSettings,
    manageRaids,
    search,
    manageRoles,
    startCommercial,
    sendShoutout,
    getVideos,
    downloadClip
  ],
  triggerGroups: [streamEvents],
  triggers: [streamOnline, streamOffline],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.twitch.tv/helix/users',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.twitch.tv/api/v2/status.json'
      }
    })
  }
});
