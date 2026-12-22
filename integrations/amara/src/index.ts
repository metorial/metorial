import { Slate } from 'slates';
import { spec } from './spec';
import {
  createVideo,
  deleteSubtitles,
  deleteVideo,
  getActivity,
  getSubtitles,
  getUser,
  getVideo,
  listLanguages,
  listProjects,
  listSubtitleLanguages,
  listSubtitleRequests,
  listSubtitleVersions,
  listTeamMembers,
  listTeams,
  listVideos,
  manageApplication,
  manageProject,
  manageSubtitleRequest,
  manageTeam,
  manageTeamMember,
  sendMessage,
  subtitleActions,
  subtitleNotes,
  teamLanguages,
  updateVideo,
  uploadSubtitles
} from './tools';
import { activityEvents, activityTriggers } from './triggers/activity';
import { notificationEvents, notificationTriggers } from './triggers/notifications';

export let provider = Slate.create({
  spec,
  tools: [
    listVideos,
    getVideo,
    createVideo,
    updateVideo,
    deleteVideo,
    listSubtitleLanguages,
    listSubtitleVersions,
    getSubtitles,
    uploadSubtitles,
    deleteSubtitles,
    subtitleActions,
    subtitleNotes,
    listTeams,
    manageTeam,
    listTeamMembers,
    manageTeamMember,
    listProjects,
    manageProject,
    manageApplication,
    teamLanguages,
    listSubtitleRequests,
    manageSubtitleRequest,
    getActivity,
    getUser,
    sendMessage,
    listLanguages
  ],
  triggerGroups: [activityEvents, notificationEvents],
  triggers: [...activityTriggers, ...notificationTriggers]
});
