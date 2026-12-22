import { Slate } from 'slates';
import { spec } from './spec';
import {
  createRecord,
  deleteRecord,
  getAppMetadata,
  getRecord,
  getRecordFile,
  getRecords,
  updateRecord,
  uploadFile
} from './tools';
import { recordCreated, recordEvents } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    getRecords,
    getRecord,
    getRecordFile,
    createRecord,
    updateRecord,
    deleteRecord,
    getAppMetadata,
    uploadFile
  ],
  triggerGroups: [recordEvents],
  triggers: [recordCreated]
});
