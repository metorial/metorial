import { Slate } from 'slates';
import { spec } from './spec';
import {
  deleteRows,
  describeTable,
  executeQuery,
  insertRows,
  listDatabases,
  listTables,
  manageDatabase,
  manageIndexes,
  manageTable,
  manageUsers,
  updateRows
} from './tools';
import { appendOnlyRows, rowAppended } from './triggers/append-only-rows';

export let provider = Slate.create({
  spec,
  tools: [
    executeQuery,
    listTables,
    describeTable,
    insertRows,
    updateRows,
    deleteRows,
    manageDatabase,
    manageTable,
    manageIndexes,
    listDatabases,
    manageUsers
  ],
  triggerGroups: [appendOnlyRows],
  triggers: [rowAppended]
});
