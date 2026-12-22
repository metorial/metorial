import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { runSteps, type Step } from '../lib/steps';
import { spec } from '../spec';

let chatSchema = z.object({
  chatId: z.string().describe('Unique identifier of the chat'),
  channelId: z.string().describe('Channel the chat belongs to'),
  contactId: z.string().optional().describe('Associated contact ID'),
  status: z.string().describe('Chat status (OPEN, CLOSED, SNOOZED)'),
  isUnread: z.boolean().optional().describe('Whether the chat has unread messages'),
  assignedUserId: z.string().nullable().optional().describe('Assigned user ID'),
  assignedTeamId: z.string().nullable().optional().describe('Assigned team ID'),
  lastMessageAt: z.string().nullable().optional().describe('When the last message was sent'),
  createdAt: z.string().optional().describe('When the chat was created'),
  updatedAt: z.string().optional().describe('When the chat was last updated')
});

let mapChat = (chat: any) => ({
  chatId: chat.id as string,
  channelId: chat.channelId as string,
  contactId: chat.contactId ?? undefined,
  status: String(chat.status).toUpperCase(),
  isUnread: chat.isUnread ?? undefined,
  assignedUserId: chat.assignedUserId ?? null,
  assignedTeamId: chat.assignedTeamId ?? null,
  lastMessageAt: chat.latestMessage?.timestamp ?? null,
  createdAt: chat.createdAt ?? undefined,
  updatedAt: chat.updatedAt ?? undefined
});

export let listChatsTool = SlateTool.create(spec, {
  name: 'List Chats',
  key: 'list_chats',
  description: `List chats on a specific channel, most recent message first, one page at a time. Returns chat IDs, statuses, contact associations, assignment details, and message timestamps. Use this to find ongoing conversations.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      channelId: z.string().describe('Channel ID to list chats for'),
      page: z.number().int().min(0).optional().describe('Page number, starting at 0'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Chats per page (default 100)')
    })
  )
  .output(
    z.object({
      chats: z.array(chatSchema).describe('List of chats'),
      total: z.number().optional().describe('Total number of chats on the channel')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let { channelId, page = 0, limit = 100 } = ctx.input;
    if (!/^[\w-]+$/.test(channelId)) {
      throw createApiServiceError('Invalid channel ID. Use List Channels to find it.');
    }
    let result = await client.searchChats({
      query: `equals(channelId, '${channelId}')`,
      sortBy: "desc(latestMessageTimestamp, 'nulls last')",
      pagination: { page, limit }
    });
    let chats = result.data.map(mapChat);

    return {
      output: { chats, total: result.pagination?.total },
      message: `Found **${chats.length}** chat(s).`
    };
  })
  .build();

export let updateChatTool = SlateTool.create(spec, {
  name: 'Update Chat',
  key: 'update_chat',
  description: `Update a chat's properties including status, read state, and assignment. Use this to close or reopen chats, mark them as read/unread, or assign them to team members. Each change is applied separately; if one fails, the error lists which changes were already applied.`
})
  .input(
    z.object({
      channelId: z.string().describe('Channel ID the chat belongs to'),
      chatId: z.string().describe('ID of the chat to update'),
      isUnread: z.boolean().optional().describe('Mark as unread or read'),
      status: z.enum(['OPEN', 'CLOSED', 'SNOOZED']).optional().describe('New chat status'),
      assignedUserId: z
        .string()
        .nullable()
        .optional()
        .describe('User ID to assign the chat to (null to unassign)'),
      assignedTeamId: z
        .string()
        .nullable()
        .optional()
        .describe('Team ID to assign the chat to (null to unassign)')
    })
  )
  .output(chatSchema)
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });

    let { channelId, chatId, isUnread, status, assignedUserId, assignedTeamId } = ctx.input;

    let chat = await client.getChatById(chatId);
    if (chat.channelId !== channelId) {
      throw createApiServiceError('This chat does not belong to the given channel.');
    }

    let steps: Step[] = [];
    let step = (
      label: string,
      ...action: [Parameters<Client['chatAction']>[1], Record<string, string | null>?]
    ) =>
      steps.push({
        label,
        run: async () => {
          chat = await client.chatAction(chatId, ...action);
        }
      });

    if (status !== undefined) step('status', 'status', { status: status.toLowerCase() });
    if (assignedUserId !== undefined) {
      step('user assignment', 'assign_user', { userId: assignedUserId });
    }
    if (assignedTeamId !== undefined) {
      step('team assignment', 'assign_team', { teamId: assignedTeamId });
    }
    if (isUnread !== undefined) {
      step('read state', isUnread ? 'mark_as_unread' : 'mark_as_read');
    }
    await runSteps(steps);

    let output = mapChat(chat);

    return {
      output,
      message: `Updated chat **${output.chatId}** — status: **${output.status}**.`
    };
  })
  .build();
