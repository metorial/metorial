import { createPublicHealthCheck, Slate } from 'slates';
import { telegramChatAdapter } from './chat';
import { spec } from './spec';
import {
  answerCallbackQueryTool,
  answerInlineQueryTool,
  deleteMessageTool,
  editMessageTool,
  forwardMessageTool,
  getBotInfoTool,
  getChatTool,
  getFileTool,
  getFileUrl,
  getUpdatesTool,
  manageChatMemberTool,
  pinMessageTool,
  sendInvoiceTool,
  sendMediaTool,
  sendMessageTool,
  sendPollTool,
  stopPollTool,
  updateChatTool
} from './tools';
import { telegramUpdatesTriggerGroup } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    sendMessageTool,
    editMessageTool,
    deleteMessageTool,
    forwardMessageTool,
    sendMediaTool,
    getChatTool,
    updateChatTool,
    manageChatMemberTool,
    pinMessageTool,
    sendPollTool,
    stopPollTool,
    sendInvoiceTool,
    answerCallbackQueryTool,
    answerInlineQueryTool,
    getFileTool,
    getBotInfoTool,
    getUpdatesTool,
    getFileUrl
  ],
  adapters: [telegramChatAdapter],
  triggerGroups: [telegramUpdatesTriggerGroup],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.telegram.org/bot0:invalid/getMe',
          expectStatus: [401],
          bodyIncludes: 'Unauthorized'
        }
      ]
    })
  }
});
