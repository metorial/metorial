import { Slate } from 'slates';
import { spec } from './spec';
import {
  addChatNote,
  archiveChatConversation,
  createSmartGroup,
  deletePerson,
  getChatMessages,
  getHistoricalAnalytics,
  getPerson,
  getPersonActivity,
  getRealtimeAnalytics,
  getSmartGroupMembers,
  getTokenInfo,
  identifyUser,
  listChats,
  listSites,
  listSmartGroups,
  searchPeople,
  sendChatMessage,
  trackEvent,
  trackPageview,
  trackTransaction
} from './tools';
import { membershipTriggers, smartGroupMembership } from './triggers/polling-trigger-groups';

export let provider = Slate.create({
  spec,
  tools: [
    identifyUser,
    trackEvent,
    trackTransaction,
    trackPageview,
    searchPeople,
    getPerson,
    deletePerson,
    getRealtimeAnalytics,
    getHistoricalAnalytics,
    listChats,
    getChatMessages,
    sendChatMessage,
    addChatNote,
    archiveChatConversation,
    listSmartGroups,
    getSmartGroupMembers,
    createSmartGroup,
    listSites,
    getTokenInfo,
    getPersonActivity
  ],
  triggerGroups: [smartGroupMembership],
  triggers: membershipTriggers
});
