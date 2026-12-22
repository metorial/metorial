import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  checkSmsOptOut,
  confirmSubscription,
  createTopic,
  deleteTopic,
  getSmsStatus,
  getSubscription,
  getTopic,
  listOriginationNumbers,
  listSubscriptions,
  listTopics,
  publishBatch,
  publishMessage,
  sendSms,
  subscribeToTopic,
  unsubscribeFromTopic,
  updateSmsSettings,
  updateSubscription,
  updateTopic
} from './tools';
import { topicMessagePublished, topicNotifications } from './triggers/topic-notifications';

export let provider = Slate.create({
  spec,
  tools: [
    createTopic,
    deleteTopic,
    listTopics,
    getTopic,
    updateTopic,
    publishMessage,
    publishBatch,
    subscribeToTopic,
    unsubscribeFromTopic,
    getSubscription,
    listSubscriptions,
    updateSubscription,
    confirmSubscription,
    sendSms,
    getSmsStatus,
    updateSmsSettings,
    checkSmsOptOut,
    listOriginationNumbers
  ],
  triggerGroups: [topicNotifications],
  triggers: [topicMessagePublished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://sns.us-east-1.amazonaws.com/',
          expectStatus: [404],
          bodyIncludes: 'UnknownOperationException'
        }
      ]
    })
  }
});
