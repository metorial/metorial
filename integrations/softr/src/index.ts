import { Slate } from 'slates';
import { spec } from './spec';
import {
  createRecord,
  createUser,
  deleteRecord,
  deleteUser,
  generateMagicLink,
  getRecords,
  listDatabases,
  listTables,
  listTableViews,
  manageDatabase,
  manageTable,
  manageTableField,
  manageUserLifecycle,
  searchRecords,
  syncUsers,
  updateRecord,
  validateToken
} from './tools';

import { recordEvents, triggers } from './triggers';

export let provider = Slate.create({
  spec,
  triggerGroups: [recordEvents],
  triggers,
  tools: [
    createUser,
    deleteUser,
    generateMagicLink,
    syncUsers,
    validateToken,
    listDatabases,
    manageDatabase,
    listTables,
    listTableViews,
    manageUserLifecycle,
    manageTable,
    manageTableField,
    getRecords,
    createRecord,
    updateRecord,
    deleteRecord,
    searchRecords
  ]
});
