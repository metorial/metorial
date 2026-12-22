import { Slate } from 'slates';
import { spec } from './spec';
import {
  batchUpsertObjects,
  createObject,
  deleteObject,
  executeView,
  getObject,
  getSchema,
  listObjects,
  listUsers,
  listViews,
  triggerSkillWebhook,
  updateObject
} from './tools';
import { recordCreated, recordEvents } from './triggers/records';

export let provider = Slate.create({
  spec,
  tools: [
    listObjects,
    getObject,
    createObject,
    updateObject,
    deleteObject,
    batchUpsertObjects,
    getSchema,
    listUsers,
    listViews,
    executeView,
    triggerSkillWebhook
  ],
  triggerGroups: [recordEvents],
  triggers: [recordCreated]
});
