import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelJob,
  copyTable,
  createDataset,
  createRoutine,
  createTable,
  deleteDataset,
  deleteModel,
  deleteRoutine,
  deleteTable,
  executeQuery,
  executeSqlReadonly,
  exportData,
  getCurrentUser,
  getDataset,
  getJob,
  getModel,
  getRoutine,
  getTable,
  insertRows,
  listDatasets,
  listJobs,
  listModels,
  listRoutines,
  listTables,
  loadData,
  readTableData,
  updateDataset,
  updateModel,
  updateTable
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    executeQuery,
    executeSqlReadonly,
    listDatasets,
    getDataset,
    createDataset,
    updateDataset,
    deleteDataset,
    listTables,
    getTable,
    createTable,
    updateTable,
    deleteTable,
    loadData,
    exportData,
    listJobs,
    getJob,
    cancelJob,
    readTableData,
    insertRows,
    copyTable,
    listModels,
    getModel,
    updateModel,
    deleteModel,
    listRoutines,
    getRoutine,
    createRoutine,
    deleteRoutine
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://bigquery.googleapis.com/bigquery/v2/projects',
          expectStatus: [401]
        }
      ]
    })
  }
});
