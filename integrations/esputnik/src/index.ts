import { Slate } from 'slates';
import { spec } from './spec';
import {
  addOrders,
  bulkUpsertContacts,
  deleteContact,
  deleteOrders,
  generateEvent,
  getAccountInfo,
  getAdditionalFields,
  getContact,
  getContactImportStatus,
  getMessageStatus,
  getSegmentContacts,
  listSegments,
  manageUnsubscribes,
  searchContacts,
  sendEmail,
  sendPreparedMessage,
  sendSms,
  updateSegmentMembership,
  upsertContact
} from './tools';
import { activityEvents, activityTriggers } from './triggers/message-activity';
export let provider = Slate.create({
  spec,
  tools: [
    upsertContact,
    searchContacts,
    getContact,
    deleteContact,
    bulkUpsertContacts,
    listSegments,
    getSegmentContacts,
    updateSegmentMembership,
    sendEmail,
    sendSms,
    sendPreparedMessage,
    getMessageStatus,
    generateEvent,
    addOrders,
    deleteOrders,
    getAccountInfo,
    getAdditionalFields,
    getContactImportStatus,
    manageUnsubscribes
  ],
  triggerGroups: [activityEvents],
  triggers: [...activityTriggers]
});
