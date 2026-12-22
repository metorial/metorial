import { Slate } from 'slates';
import { spec } from './spec';
import {
  createRecord,
  deleteRecord,
  getFieldMetadata,
  getPicklistValues,
  getRecord,
  getRelatedRecords,
  listObjectFields,
  listObjects,
  listRecords,
  queryRecords,
  queryRecordsV3,
  updateRecord
} from './tools';
import { accountEvents, accountTriggers } from './triggers';
import {
  contactAutomation,
  contactCreated
} from './triggers/contact-automation-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    getRecord,
    listRecords,
    createRecord,
    updateRecord,
    deleteRecord,
    queryRecords,
    queryRecordsV3,
    getRelatedRecords,
    listObjects,
    listObjectFields,
    getPicklistValues,
    getFieldMetadata
  ],
  triggerGroups: [accountEvents, contactAutomation],
  triggers: [...accountTriggers, contactCreated]
});
