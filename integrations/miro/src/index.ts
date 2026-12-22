import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  attachTag,
  copyBoard,
  createBoard,
  createBoardItem,
  createConnector,
  createTag,
  deleteBoard,
  deleteBoardItem,
  deleteConnector,
  deleteTag,
  detachTag,
  getBoard,
  getBoardItems,
  getBoardMembers,
  getConnectors,
  getCurrentUser,
  getFrameItems,
  getTags,
  listBoards,
  removeBoardMember,
  shareBoard,
  updateBoard,
  updateBoardItem,
  updateBoardMember,
  updateTag
} from './tools';
import { boardActivity, boardCreated, boardUpdated } from './triggers/board-activity';

export let provider = Slate.create({
  spec,
  tools: [
    createBoard,
    getBoard,
    listBoards,
    updateBoard,
    deleteBoard,
    copyBoard,
    createBoardItem,
    updateBoardItem,
    getBoardItems,
    getCurrentUser,
    getFrameItems,
    deleteBoardItem,
    createConnector,
    getConnectors,
    deleteConnector,
    createTag,
    updateTag,
    getTags,
    attachTag,
    detachTag,
    deleteTag,
    shareBoard,
    getBoardMembers,
    updateBoardMember,
    removeBoardMember
  ],
  triggerGroups: [boardActivity],
  triggers: [boardCreated, boardUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.miro.com/v2/boards',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.miro.com/api/v2/status.json'
      }
    })
  }
});
