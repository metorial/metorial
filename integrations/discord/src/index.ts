import { createPublicHealthCheck, Slate } from '@slates/provider';
import { discordChatAdapter, discordGetFileUrl } from './chat';
import { spec } from './spec';
import {
  getAuditLogTool,
  getCurrentUser,
  manageApplicationCommands,
  manageAutoModerationTool,
  manageChannels,
  manageEmojis,
  manageGuild,
  manageInvites,
  manageMembers,
  manageMessages,
  manageReactions,
  manageRoles,
  manageScheduledEventsTool,
  manageThreads,
  manageWebhooks,
  openDmChannel,
  sendMessage
} from './tools';
import { discordGatewayTriggerGroup } from './triggers/gateway';
export let provider = Slate.create({
  spec,
  tools: [
    sendMessage,
    manageMessages,
    manageGuild,
    manageChannels,
    manageMembers,
    manageInvites,
    manageThreads,
    manageRoles,
    manageReactions,
    manageWebhooks,
    getAuditLogTool,
    manageScheduledEventsTool,
    manageAutoModerationTool,
    manageApplicationCommands,
    manageEmojis,
    getCurrentUser,
    openDmChannel,
    discordGetFileUrl
  ],
  adapters: [discordChatAdapter],
  triggers: [],
  triggerGroups: [discordGatewayTriggerGroup],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://discord.com/api/v10/users/@me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://discordstatus.com/api/v2/status.json'
      }
    })
  }
});
