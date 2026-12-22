import { Slate } from 'slates';
import { spec } from './spec';
import {
  deleteChannel,
  deleteMedia,
  deleteSchedules,
  finishMediaUpload,
  generateAiContent,
  getAiCredits,
  getTeam,
  importMedia,
  listChannels,
  listMedia,
  listPinterestBoards,
  listScheduleGroups,
  listSchedules,
  listTeamMembers,
  listTeams,
  manageScheduleGroup,
  manageTeam,
  manageTeamMembership,
  schedulePost,
  startMediaUpload
} from './tools';

import { groupFailed, groupPublished, publicationEvents } from './triggers/publication-events';

export let provider = Slate.create({
  spec,
  triggerGroups: [publicationEvents],
  triggers: [groupPublished, groupFailed],
  tools: [
    listTeams.build(),
    getTeam.build(),
    manageTeam.build(),
    listTeamMembers.build(),
    manageTeamMembership.build(),
    listChannels.build(),
    deleteChannel.build(),
    schedulePost.build(),
    listSchedules.build(),
    deleteSchedules.build(),
    manageScheduleGroup.build(),
    listScheduleGroups.build(),
    importMedia.build(),
    startMediaUpload.build(),
    finishMediaUpload.build(),
    listMedia.build(),
    deleteMedia.build(),
    generateAiContent.build(),
    getAiCredits.build(),
    listPinterestBoards.build()
  ]
});
