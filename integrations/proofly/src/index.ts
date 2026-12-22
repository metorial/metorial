import { Slate } from 'slates';
import { spec } from './spec';
import {
  createConversion,
  getActivityLogs,
  getCampaignNotifications,
  getNotification,
  getNotificationData,
  getUserInfo,
  listCampaigns,
  toggleCampaign
} from './tools';
import { notificationDataCreated, notificationDataEvents } from './triggers/notification-data';

export let provider = Slate.create({
  spec,
  tools: [
    getUserInfo,
    getActivityLogs,
    listCampaigns,
    getCampaignNotifications,
    toggleCampaign,
    getNotificationData,
    getNotification,
    createConversion
  ],
  triggerGroups: [notificationDataEvents],
  triggers: [notificationDataCreated]
});
