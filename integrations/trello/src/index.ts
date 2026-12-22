import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addAttachment,
  addComment,
  getActivity,
  getBoardMembers,
  getBoards,
  getCard,
  getCards,
  getLists,
  getNotifications,
  getWorkspaces,
  manageAttachments,
  manageBoard,
  manageCard,
  manageCardMembers,
  manageChecklist,
  manageComments,
  manageCustomFields,
  manageLabels,
  manageList,
  search
} from './tools';
import { boardActions, boardActionTriggers } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    getBoards,
    manageBoard,
    getLists,
    manageList,
    getCards,
    getCard,
    manageCard,
    manageChecklist,
    manageLabels,
    addComment,
    manageComments,
    manageCardMembers,
    search,
    getBoardMembers,
    addAttachment,
    manageAttachments,
    manageCustomFields,
    getWorkspaces,
    getNotifications,
    getActivity
  ],
  triggerGroups: [boardActions],
  triggers: boardActionTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.trello.com/1/boards/4d5ea62fd76aa1136000000c',
          expectStatus: [200],
          bodyIncludes: '"id"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.trello.com/1/members/me',
          expectStatus: [400],
          bodyIncludes: 'invalid token'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://trello.status.atlassian.com/api/v2/status.json'
      }
    })
  }
});
