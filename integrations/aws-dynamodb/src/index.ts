import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  batchGetItems,
  batchWriteItems,
  createTable,
  deleteItem,
  deleteTable,
  describeBackup,
  describeStream,
  describeTable,
  executePartiql,
  getItem,
  getStreamRecords,
  listStreams,
  listTables,
  manageBackups,
  manageTtl,
  putItem,
  queryItems,
  restoreTableFromBackup,
  scanItems,
  transactGetItems,
  transactWrite,
  updateItem,
  updateTable
} from './tools';
import { itemInserted, itemModified, itemRemoved, streamItems } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    createTable,
    describeTable,
    listTables,
    deleteTable,
    updateTable,
    putItem,
    getItem,
    updateItem,
    deleteItem,
    queryItems,
    scanItems,
    executePartiql,
    batchWriteItems,
    batchGetItems,
    transactGetItems,
    transactWrite,
    listStreams,
    describeStream,
    getStreamRecords,
    manageTtl,
    manageBackups,
    describeBackup,
    restoreTableFromBackup
  ],
  triggerGroups: [streamItems],
  triggers: [itemInserted, itemModified, itemRemoved],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://dynamodb.us-east-1.amazonaws.com/',
          expectStatus: [200],
          bodyIncludes: 'healthy'
        }
      ]
    })
  }
});
