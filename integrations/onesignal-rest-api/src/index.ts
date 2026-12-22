import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelNotification,
  createApp,
  createSegment,
  createSubscription,
  createTemplate,
  createUser,
  deleteSegment,
  deleteSubscription,
  deleteTemplate,
  deleteUser,
  deleteUserAlias,
  exportData,
  getApp,
  getExportFileUrl,
  getTemplate,
  getUser,
  listApps,
  listSegments,
  listTemplates,
  sendNotification,
  transferSubscription,
  updateApp,
  updateSubscription,
  updateTemplate,
  updateUser,
  updateUserAliases,
  viewNotifications
} from './tools';
import { messageDeliveryProblem, messageEngagement, messageEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    sendNotification,
    viewNotifications,
    cancelNotification,
    createUser,
    getUser,
    updateUser,
    updateUserAliases,
    deleteUser,
    deleteUserAlias,
    createSubscription,
    updateSubscription,
    deleteSubscription,
    transferSubscription,
    createSegment,
    listSegments,
    deleteSegment,
    createTemplate,
    listTemplates,
    getTemplate,
    updateTemplate,
    deleteTemplate,
    listApps,
    getApp,
    createApp,
    updateApp,
    exportData,
    getExportFileUrl
  ],
  triggerGroups: [messageEvents],
  triggers: [messageEngagement, messageDeliveryProblem],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.onesignal.com/apps',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.onesignal.com/api/v2/status.json'
      }
    })
  }
});
