import { Slate } from 'slates';
import { spec } from './spec';
import {
  createObject,
  deleteFile,
  deleteObject,
  findUsers,
  getTableSchema,
  listFiles,
  manageCache,
  manageCounter,
  manageRelations,
  publishMessage,
  queryObjects,
  registerUser,
  sendEmail,
  updateObject
} from './tools';
import { objectCreated, objectEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    createObject,
    queryObjects,
    updateObject,
    deleteObject,
    findUsers,
    registerUser,
    listFiles,
    deleteFile,
    publishMessage,
    sendEmail,
    manageCounter,
    manageCache,
    getTableSchema,
    manageRelations
  ],
  triggerGroups: [objectEvents],
  triggers: [objectCreated]
});
