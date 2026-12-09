import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addComment,
  appendBlocks,
  createDatabase,
  createPage,
  deleteBlock,
  getBlockChildren,
  getDatabase,
  getPage,
  listComments,
  listUsers,
  queryDatabase,
  search,
  updateBlock,
  updateDatabase,
  updatePage
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    createPage,
    getPage,
    updatePage,
    search,
    queryDatabase,
    getDatabase,
    createDatabase,
    updateDatabase,
    getBlockChildren,
    appendBlocks,
    updateBlock,
    deleteBlock,
    addComment,
    listComments,
    listUsers
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.notion.com/v1/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.notion-status.com/api/v2/status.json'
      }
    })
  }
});
