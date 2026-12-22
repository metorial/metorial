import { Slate } from 'slates';
import { spec } from './spec';
import {
  deprovisionUser,
  getEventReport,
  getSharedFolders,
  getUsers,
  manageGroupMembership,
  manageUser,
  provisionUsers
} from './tools';
import { adminActionRecorded, failedLoginRecorded, reportEvents } from './triggers/events';
export let provider = Slate.create({
  spec,
  tools: [
    getUsers,
    provisionUsers,
    deprovisionUser,
    manageUser,
    manageGroupMembership,
    getSharedFolders,
    getEventReport
  ],
  triggerGroups: [reportEvents],
  triggers: [failedLoginRecorded, adminActionRecorded]
});
