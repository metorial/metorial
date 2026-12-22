import { Slate } from 'slates';
import { spec } from './spec';
import {
  downloadAttachment,
  getConversationContext,
  getProfile,
  manageReplyDraft,
  searchConversations,
  sendReply,
  triageConversation
} from './tools';
import { inboxEvents, inboxMessageAdded } from './triggers/inbox-events';
export let provider = Slate.create({
  spec,
  tools: [
    getProfile.build(),
    downloadAttachment.build(),
    searchConversations.build(),
    getConversationContext.build(),
    triageConversation.build(),
    manageReplyDraft.build(),
    sendReply.build()
  ],
  triggerGroups: [inboxEvents],
  triggers: [inboxMessageAdded]
});
