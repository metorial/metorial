import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  rememberPageToken,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { GMAIL_FULL, GMAIL_MODIFY, GMAIL_READ } from '../auth';
import { Client, historyIdSchema } from '../lib/client';
import { spec } from '../spec';

const mailboxSchema = z.email();
const stateSchema = z.object({
  mailbox: mailboxSchema,
  historyId: historyIdSchema
});
const eventSchema = z.object({
  mailbox: mailboxSchema,
  historyId: historyIdSchema,
  messageId: z.string().min(1),
  threadId: z.string().min(1)
});
type InboxEvent = z.infer<typeof eventSchema>;
const eventId = (event: InboxEvent) => JSON.stringify([event.mailbox, event.messageId]);
const maximumPages = 10;

export const inboxEvents = triggerGroup(spec, {
  key: 'inbox_events',
  name: 'Inbox Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const scopes = ctx.auth.grantedScopes;
      if (
        scopes?.length &&
        !scopes.some(scope => [GMAIL_READ, GMAIL_MODIFY, GMAIL_FULL].includes(scope))
      )
        throw createApiServiceError('Reconnect with Gmail read access to monitor the inbox.');
      const client = new Client({ token: ctx.auth.token, userId: 'me' });
      const profile = await client.getProfile();
      const current = parseWithServiceError(
        stateSchema,
        { mailbox: profile.emailAddress.toLowerCase(), historyId: profile.historyId },
        'Gmail did not return a valid inbox history checkpoint.'
      );
      if (ctx.input.state == null) return { events: [], updatedState: current };
      const previous = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid saved Gmail inbox checkpoint.'
      );
      if (previous.mailbox !== current.mailbox)
        throw createApiServiceError(
          'The inbox checkpoint belongs to a different Gmail mailbox.'
        );
      if (BigInt(current.historyId) < BigInt(previous.historyId))
        throw createApiServiceError(
          'Gmail returned an inbox checkpoint older than the saved one.'
        );
      if (current.historyId === previous.historyId) return { events: [] };
      const events = new Map<string, { payload: InboxEvent; idempotencyKey: string }>();
      const tokens = new Set<string>();
      let historyId = previous.historyId;
      let pageToken: string | undefined;
      for (let pageIndex = 0; pageIndex < maximumPages; pageIndex++) {
        let page: Awaited<ReturnType<Client['listInboxHistory']>>;
        try {
          page = await client.listInboxHistory(previous.historyId, pageToken);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          // Expired history never comes back; restart from the current mailbox.
          ctx.warn('superhuman_gmail_inbox_history_expired');
          return { events: [...events.values()], updatedState: current };
        }
        for (const record of page.history ?? []) {
          if (BigInt(record.id) <= BigInt(historyId))
            throw createApiServiceError('Gmail returned inbox history records out of order.');
          historyId = record.id;
          for (const { message } of record.messagesAdded ?? []) {
            const payload = {
              mailbox: current.mailbox,
              historyId: record.id,
              messageId: message.id,
              threadId: message.threadId
            };
            const key = eventId(payload);
            if (!events.has(key)) events.set(key, { payload, idempotencyKey: key });
          }
        }
        if (!page.nextPageToken) {
          if (BigInt(page.historyId) < BigInt(historyId))
            throw createApiServiceError(
              'Gmail returned an invalid inbox history high-water mark.'
            );
          return {
            events: [...events.values()],
            updatedState: { mailbox: current.mailbox, historyId: page.historyId }
          };
        }
        if (!rememberPageToken(tokens, page.nextPageToken))
          throw createApiServiceError('Gmail repeated an inbox history page token.');
        pageToken = page.nextPageToken;
      }
      if (historyId === previous.historyId)
        throw createApiServiceError(
          'Gmail inbox polling reached its page limit with no progress.'
        );
      return {
        events: [...events.values()],
        updatedState: { mailbox: current.mailbox, historyId }
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const profile = await new Client({ token: auth.token, userId: 'me' }).getProfile();
    return [{ mailbox: profile.emailAddress.toLowerCase() }];
  })
  .build();

export const inboxMessageAdded = SlateTrigger.create(spec, {
  key: 'inbox_message_added',
  name: 'Inbox Message Added',
  description: 'A new message was recorded in the connected Gmail inbox.'
})
  .triggerGroup(inboxEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['mailbox', 'messageId', 'threadId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'inbox.message_added',
    id: eventId(input),
    output: input
  }))
  .build();
