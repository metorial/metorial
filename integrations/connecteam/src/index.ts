import { Slate } from 'slates';
import { spec } from './spec';
import {
  createUser,
  getAccount,
  getCustomFields,
  listConversations,
  listTimeOffRequests,
  listUsers,
  manageForms,
  manageJobs,
  manageOnboarding,
  manageScheduler,
  manageTasks,
  manageTimeClock,
  manageTimeOff,
  sendChatMessage,
  updateUser
} from './tools';
import { userEvents, userTriggers } from './triggers/users';

export let provider = Slate.create({
  spec,
  tools: [
    listUsers,
    getAccount,
    createUser,
    updateUser,
    getCustomFields,
    manageTimeClock,
    manageTimeOff,
    listTimeOffRequests,
    manageScheduler,
    manageJobs,
    manageForms,
    manageTasks,
    sendChatMessage,
    listConversations,
    manageOnboarding
  ],
  triggerGroups: [userEvents],
  triggers: userTriggers
});
