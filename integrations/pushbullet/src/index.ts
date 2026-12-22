import { Slate } from 'slates';
import { spec } from './spec';
import {
  createChannel,
  getChannelInfo,
  getCurrentUser,
  listChats,
  listDevices,
  listPushes,
  listSubscriptions,
  manageChat,
  manageDevice,
  managePush,
  manageSubscription,
  requestFileUpload,
  sendClipboard,
  sendPush,
  sendSms
} from './tools';
import { pushEvents, pushReceived } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    createChannel,
    sendPush,
    listPushes,
    managePush,
    listDevices,
    manageDevice,
    sendSms,
    listChats,
    manageChat,
    listSubscriptions,
    manageSubscription,
    getChannelInfo,
    sendClipboard,
    requestFileUpload
  ],
  triggerGroups: [pushEvents],
  triggers: [pushReceived]
});
