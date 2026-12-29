import {
  buildApiServiceError,
  createApiServiceError,
  getServiceErrorData,
  getUpstreamErrorStatus,
  parseWithServiceError,
  rememberPageToken,
  SlateError,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import {
  deltaMessageSchema,
  digest,
  identitySchema,
  inboxEvent,
  inboxEventSchema,
  type ReadHistory,
  readHistorySchema
} from './event-schemas';

const pageBudget = 5;
// The first sync reads the whole folder and reports only mail received since it began.
const baselinePageBudget = 20;
const recentPageLimit = 32;
const firstQuery =
  '$select=id,changeKey,lastModifiedDateTime,conversationId,subject,sender,isRead,receivedDateTime,webLink';

let cursorSchema = z.string().min(1).max(16384);
let stateSchema = z.object({
  mailboxId: identitySchema.shape.id,
  folderId: identitySchema.shape.id,
  ready: z.boolean(),
  startedAt: z.number().int().optional(),
  cursor: cursorSchema.nullable(),
  recentPages: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(recentPageLimit),
  readHistory: readHistorySchema
});
let pageSchema = z.object({
  value: z.array(deltaMessageSchema).max(1000),
  '@odata.nextLink': cursorSchema.optional(),
  '@odata.deltaLink': cursorSchema.optional()
});

function invalidCursor() {
  return createApiServiceError('Microsoft Graph returned an invalid Inbox continuation.', {
    reason: 'outlook_inbox_cursor_invalid'
  });
}

function cursorQuery(cursor: string, mailboxId: string, folderId: string) {
  let url: URL;
  try {
    url = new URL(cursor);
  } catch {
    throw invalidCursor();
  }
  // Graph documents both /mailFolders/{id} and /mailFolders('{id}') links, and the same for users.
  let path =
    /^\/v1\.0\/(?:me|users(?:\/([^/]+)|\('([^/']+)'\)))\/mailfolders(?:\/([^/]+)|\('([^/]+)'\))\/messages\/(?:microsoft\.graph\.)?delta$/i.exec(
      url.pathname
    );
  let mailbox = path?.[1] ?? path?.[2];
  if (
    url.origin !== 'https://graph.microsoft.com' ||
    url.username ||
    url.password ||
    url.hash ||
    !path ||
    (mailbox !== undefined && ![mailboxId, encodeURIComponent(mailboxId)].includes(mailbox)) ||
    ![folderId, encodeURIComponent(folderId)].includes(path[3] ?? path[4] ?? '') ||
    !url.search
  ) {
    throw invalidCursor();
  }
  // Identify repeated continuations even if Graph varies the URL's path syntax.
  return url.search.slice(1);
}

async function getMailboxId(client: Client) {
  try {
    return parseWithServiceError(
      identitySchema,
      await client.getMailboxIdentity(),
      'Microsoft Graph returned an invalid mailbox identity.',
      { reason: 'outlook_inbox_identity_invalid' }
    ).id;
  } catch (error) {
    throw buildApiServiceError(error, {
      providerLabel: 'Microsoft Graph',
      operation: 'read the signed-in mailbox identity',
      reason: 'outlook_inbox_identity_failed'
    });
  }
}

export let inboxEvents = triggerGroup(spec, {
  key: 'inbox_events',
  name: 'Inbox Changes',
  description:
    'Checks the signed-in mailbox for messages added, changed, or removed in Inbox.',
  eventSchema: inboxEventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      try {
        let client = new Client(ctx.auth);
        let mailboxId = await getMailboxId(client);
        let state =
          ctx.input.state == null
            ? {
                mailboxId,
                folderId: parseWithServiceError(
                  identitySchema,
                  await client.getInboxIdentity(),
                  'Microsoft Graph returned an invalid Inbox folder identity.',
                  { reason: 'outlook_inbox_identity_invalid' }
                ).id,
                ready: false,
                startedAt: Date.now(),
                cursor: null,
                recentPages: [],
                readHistory: []
              }
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'The saved Inbox checkpoint is invalid.',
                { reason: 'outlook_inbox_state_invalid' }
              );
        if (state.mailboxId !== mailboxId) {
          throw createApiServiceError('The Inbox checkpoint belongs to a different mailbox.', {
            reason: 'outlook_inbox_mailbox_mismatch'
          });
        }

        let changes = new Map<string, z.infer<typeof inboxEventSchema>>();
        let recentPages = new Set(state.recentPages);
        let readHistory: ReadHistory = new Map(
          state.readHistory.map(entry => [entry[0], entry])
        );
        let budget = state.ready ? pageBudget : baselinePageBudget;
        for (let i = 0; i < budget; i++) {
          let cursor = state.cursor;
          let query = cursor ? cursorQuery(cursor, mailboxId, state.folderId) : firstQuery;
          let url =
            cursor ??
            `https://graph.microsoft.com/v1.0/me/mailFolders/${encodeURIComponent(state.folderId)}/messages/delta?${query}`;
          let result: unknown;
          try {
            result = await client.getInboxDeltaPage(url);
          } catch (error) {
            let code =
              error instanceof SlateError
                ? error.data.upstream?.code
                : getServiceErrorData(error)?.upstreamCode;
            if (
              !cursor ||
              (getUpstreamErrorStatus(error) !== 410 &&
                !(typeof code === 'string' && code.toLowerCase() === 'syncstatenotfound'))
            ) {
              throw error;
            }
            ctx.warn({
              reason: 'outlook_inbox_checkpoint_expired',
              message:
                'Microsoft Graph expired the Inbox checkpoint. A new baseline is needed.'
            });
            state = {
              ...state,
              ready: false,
              startedAt: Date.now(),
              cursor: null,
              recentPages: []
            };
            break;
          }
          let page = parseWithServiceError(
            pageSchema,
            result,
            'Microsoft Graph returned an invalid Inbox change page.',
            { reason: 'outlook_inbox_page_invalid' }
          );
          let next = page['@odata.nextLink'];
          let delta = page['@odata.deltaLink'];
          if ((next === undefined) === (delta === undefined)) throw invalidCursor();
          let continuation = next ?? delta ?? '';
          let nextQuery = cursorQuery(continuation, mailboxId, state.folderId);
          if (next !== undefined && !rememberPageToken(recentPages, digest(nextQuery))) {
            throw invalidCursor();
          }
          let pageKey = digest(query);
          for (let item of page.value) {
            let event = inboxEvent(mailboxId, state.folderId, item, readHistory, pageKey);
            let isNew =
              state.ready ||
              Date.parse(item.receivedDateTime ?? '') >= (state.startedAt ?? Infinity);
            if (event && isNew) changes.set(event.id, event);
          }
          state = {
            ...state,
            ready: state.ready || delta !== undefined,
            cursor: continuation,
            recentPages: next === undefined ? [] : [...recentPages].slice(-recentPageLimit)
          };
          if (delta !== undefined) break;
        }
        return {
          events: [...changes.values()].map(payload => ({
            payload,
            idempotencyKey: payload.id
          })),
          updatedState: { ...state, readHistory: [...readHistory.values()] }
        };
      } catch (error) {
        throw buildApiServiceError(error, {
          providerLabel: 'Microsoft Graph',
          operation: 'read Outlook Inbox changes',
          reason: 'outlook_inbox_poll_failed'
        });
      }
    }
  })
  .routingMatchers(async ctx => [{ mailboxId: await getMailboxId(new Client(ctx.auth)) }])
  .build();
