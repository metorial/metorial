import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createMuralFromTemplateTool,
  createMuralTool,
  createRoomTool,
  createTagTool,
  createTemplateFromMuralTool,
  createWidgetTool,
  deleteMuralTool,
  deleteRoomTool,
  deleteTagTool,
  deleteTemplateTool,
  deleteWidgetTool,
  duplicateMuralTool,
  getChatHistoryTool,
  getCurrentUserTool,
  getMuralTool,
  getRoomTool,
  getVotingResultsTool,
  getWidgetTool,
  getWorkspaceTool,
  inviteUsersTool,
  listMuralsTool,
  listMuralUsersTool,
  listRoomsTool,
  listTagsTool,
  listTemplatesTool,
  listVotingSessionsTool,
  listWidgetsTool,
  listWorkspacesTool,
  managePrivateModeTool,
  manageTimerTool,
  removeUsersTool,
  searchTool,
  startVotingSessionTool,
  updateMuralTool,
  updateRoomTool,
  updateTagTool,
  updateWidgetTool
} from './tools';
import { muralActivity, muralCreated, muralUpdated } from './triggers/mural-activity';

export let provider = Slate.create({
  spec,
  tools: [
    getRoomTool,
    getWorkspaceTool,
    deleteWidgetTool,
    listWorkspacesTool,
    listRoomsTool,
    createRoomTool,
    updateRoomTool,
    deleteRoomTool,
    listMuralsTool,
    getMuralTool,
    createMuralTool,
    updateMuralTool,
    deleteMuralTool,
    duplicateMuralTool,
    listWidgetsTool,
    getWidgetTool,
    createWidgetTool,
    updateWidgetTool,
    listTagsTool,
    createTagTool,
    updateTagTool,
    deleteTagTool,
    listTemplatesTool,
    createTemplateFromMuralTool,
    createMuralFromTemplateTool,
    deleteTemplateTool,
    getCurrentUserTool,
    listMuralUsersTool,
    inviteUsersTool,
    removeUsersTool,
    searchTool,
    startVotingSessionTool,
    getVotingResultsTool,
    listVotingSessionsTool,
    manageTimerTool,
    managePrivateModeTool,
    getChatHistoryTool
  ],
  triggerGroups: [muralActivity],
  triggers: [muralCreated, muralUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://app.mural.co/api/public/v1/users/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
