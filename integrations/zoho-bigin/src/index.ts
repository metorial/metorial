import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addTagsToRecords,
  createNote,
  createRecord,
  createTag,
  deleteNote,
  deleteRecords,
  getCustomViews,
  getModuleFields,
  getModuleLayouts,
  getModules,
  getRecord,
  getRecords,
  getRelatedRecords,
  getUsers,
  listNotes,
  listTags,
  removeTagsFromRecord,
  searchRecords,
  updateRecord,
  upsertRecords
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    getRecords,
    getRecord,
    createRecord,
    updateRecord,
    deleteRecords,
    upsertRecords,
    searchRecords,
    listNotes,
    createNote,
    deleteNote,
    listTags,
    createTag,
    addTagsToRecords,
    removeTagsFromRecord,
    getModules,
    getModuleFields,
    getModuleLayouts,
    getCustomViews,
    getRelatedRecords,
    getUsers
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://accounts.zoho.com/.well-known/openid-configuration',
          expectStatus: [200]
        }
      ]
    })
  }
});
