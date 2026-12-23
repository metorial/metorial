import { Slate } from 'slates';
import { spec } from './spec';
import {
  addAttachment,
  addComment,
  appendBlocks,
  createDatabase,
  createPage,
  deleteBlock,
  downloadAttachment,
  getBlockChildren,
  getDatabase,
  getFileUrl,
  getPage,
  listAttachments,
  listComments,
  listUsers,
  queryDatabase,
  search,
  updateBlock,
  updateDatabase,
  updatePage
} from './tools';
import { pageUpdated, pageUpdateEvents } from './triggers/page-update-trigger-group';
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
    listAttachments,
    downloadAttachment,
    addAttachment,
    listUsers,
    getFileUrl
  ],
  triggerGroups: [pageUpdateEvents],
  triggers: [pageUpdated]
});
