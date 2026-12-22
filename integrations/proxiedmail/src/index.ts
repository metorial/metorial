import { Slate } from 'slates';
import { spec } from './spec';
import {
  browseReceivedEmails,
  createProxyEmail,
  createWebhookReceiver,
  getReceivedEmail,
  listProxyEmails,
  pollWebhookReceiver,
  updateProxyEmail
} from './tools';
import { emailReceived, receivedEmailEvents } from './triggers/received-emails';

export let provider = Slate.create({
  spec,
  tools: [
    createProxyEmail,
    listProxyEmails,
    updateProxyEmail,
    browseReceivedEmails,
    getReceivedEmail,
    createWebhookReceiver,
    pollWebhookReceiver
  ],
  triggerGroups: [receivedEmailEvents],
  triggers: [emailReceived]
});
