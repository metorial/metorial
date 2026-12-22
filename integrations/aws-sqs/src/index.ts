import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  changeMessageVisibility,
  createQueue,
  deleteMessage,
  deleteQueue,
  getQueueUrl,
  listDeadLetterSourceQueues,
  listQueues,
  manageMessageMoveTask,
  manageQueue,
  purgeQueue,
  receiveMessages,
  sendMessage,
  sendMessageBatch
} from './tools';
import { redriveTaskEvents, redriveTaskFinished } from './triggers/redrive-task-events';

export let provider = Slate.create({
  spec,
  tools: [
    createQueue,
    deleteQueue,
    listQueues,
    getQueueUrl,
    listDeadLetterSourceQueues,
    manageQueue,
    sendMessage,
    sendMessageBatch,
    receiveMessages,
    deleteMessage,
    purgeQueue,
    changeMessageVisibility,
    manageMessageMoveTask
  ],
  triggerGroups: [redriveTaskEvents],
  triggers: [redriveTaskFinished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://sqs.us-east-1.amazonaws.com/',
          expectStatus: [404],
          bodyIncludes: 'UnknownOperationException'
        }
      ]
    })
  }
});
