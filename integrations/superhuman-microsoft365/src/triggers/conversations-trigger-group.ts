import { createHash } from 'node:crypto';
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

const pageBudget = 5;
const recentPageLimit = 32;
const recentReadLimit = 1024;
const firstQuery =
  '$select=id,changeKey,lastModifiedDateTime,conversationId,subject,sender,receivedDateTime,isRead,webLink';

let identity = z.string().regex(/^[A-Za-z0-9_+=-]{1,512}$/);
let identitySchema = z.object({ id: identity });
let messageId = z.string().min(1).max(2048);
let cursorSchema = z.string().min(1).max(16384);
let readRevisionSchema = z.tuple([
  z.string().regex(/^[0-9a-f]{64}$/),
  z.boolean(),
  z.number().int().positive()
]);
type ReadHistory = Map<string, z.infer<typeof readRevisionSchema>>;
let stateSchema = z.object({
  mailboxId: identity,
  folderId: identity,
  ready: z.boolean(),
  startedAt: z.number().int().optional(),
  cursor: cursorSchema.nullable(),
  recentPages: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(recentPageLimit),
  readHistory: z.array(readRevisionSchema).max(recentReadLimit).default([])
});

let messageFields = z.object({
  conversationId: z.string().nullish(),
  subject: z.string().nullish(),
  sender: z
    .object({
      emailAddress: z.object({ name: z.string().nullish(), address: z.string().nullish() })
    })
    .nullish(),
  receivedDateTime: z.iso.datetime({ offset: true }).nullish(),
  lastModifiedDateTime: z.iso.datetime({ offset: true }).nullish(),
  webLink: z.string().nullish()
});

let messageSchema = messageFields.extend({
  id: messageId,
  '@removed': z.object({ reason: z.string().optional() }).optional(),
  '@odata.etag': z.string().optional(),
  changeKey: z.string().nullish(),
  // Microsoft's documented example also shows the string representation in a delta update.
  isRead: z.union([z.boolean(), z.enum(['true', 'false'])]).nullish()
});

let pageSchema = z.object({
  value: z.array(messageSchema).max(1000),
  '@odata.nextLink': cursorSchema.optional(),
  '@odata.deltaLink': cursorSchema.optional()
});

export let conversationOutputSchema = messageFields.extend({
  mailboxId: identity,
  folderId: identity,
  messageId,
  isRead: z.boolean().nullish()
});

export let conversationEventSchema = z.object({
  id: z.string().min(1),
  type: z.literal('conversation.message_changed'),
  message: conversationOutputSchema
});

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function observeReadRevision(
  history: ReadHistory,
  revisionId: string,
  pageKey: string,
  isRead?: boolean | null
) {
  let prior = history.get(revisionId);
  if (typeof isRead !== 'boolean') return prior ? null : revisionId;
  // Graph can replay the same revision, but reading or unreading it may not change its ETag.
  let sameRead = prior?.[1] === isRead;
  let occurrence = (prior?.[2] ?? 0) + (sameRead ? 0 : 1);
  history.delete(revisionId);
  history.set(revisionId, [revisionId, isRead, occurrence]);
  if (history.size > recentReadLimit) {
    let oldest = history.keys().next().value;
    if (oldest !== undefined) history.delete(oldest);
  }
  return sameRead ? null : digest(JSON.stringify([revisionId, pageKey, isRead, occurrence]));
}

function invalidCursor() {
  return createApiServiceError('Microsoft Graph returned an invalid Inbox continuation.', {
    reason: 'superhuman_microsoft365_inbox_cursor_invalid'
  });
}

function cursorQuery(cursor: string, mailboxId: string, folderId: string) {
  let url: URL;
  try {
    url = new URL(cursor);
  } catch {
    throw invalidCursor();
  }
  // Graph documents both /mailFolders/{id} and /mailFolders('{id}') links.
  let path =
    /^\/v1\.0\/(?:me|users\/([^/]+))\/mailfolders(?:\/([^/]+)|\('([^/]+)'\))\/messages\/(?:microsoft\.graph\.)?delta$/i.exec(
      url.pathname
    );
  if (
    url.origin !== 'https://graph.microsoft.com' ||
    url.username ||
    url.password ||
    url.hash ||
    !path ||
    (path[1] !== undefined &&
      path[1] !== mailboxId &&
      path[1] !== encodeURIComponent(mailboxId)) ||
    ![folderId, encodeURIComponent(folderId)].includes(path[2] ?? path[3] ?? '') ||
    !url.search
  ) {
    throw invalidCursor();
  }
  return url.search.slice(1);
}

async function getMailboxId(client: Client) {
  try {
    return parseWithServiceError(
      identitySchema,
      await client.getMailboxIdentity(),
      'Microsoft Graph returned an invalid mailbox identity.',
      { reason: 'superhuman_microsoft365_inbox_identity_invalid' }
    ).id;
  } catch (error) {
    throw buildApiServiceError(error, {
      providerLabel: 'Microsoft Graph',
      operation: 'read the signed-in mailbox identity',
      reason: 'superhuman_microsoft365_inbox_identity_failed'
    });
  }
}

export let inboxConversations = triggerGroup(spec, {
  key: 'inbox_conversations',
  name: 'Inbox Conversation Activity',
  description: 'Checks the signed-in Inbox for messages added to or changed in conversations.',
  eventSchema: conversationEventSchema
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
                  { reason: 'superhuman_microsoft365_inbox_identity_invalid' }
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
                { reason: 'superhuman_microsoft365_inbox_state_invalid' }
              );
        if (state.mailboxId !== mailboxId) {
          throw createApiServiceError('The Inbox checkpoint belongs to a different mailbox.', {
            reason: 'superhuman_microsoft365_inbox_mailbox_mismatch'
          });
        }

        let changes = new Map<string, z.infer<typeof conversationEventSchema>>();
        let recentPages = new Set(state.recentPages);
        let readHistory: ReadHistory = new Map(
          state.readHistory.map(entry => [entry[0], entry])
        );
        for (let i = 0; i < pageBudget; i++) {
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
              reason: 'superhuman_microsoft365_inbox_checkpoint_expired',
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
            { reason: 'superhuman_microsoft365_inbox_page_invalid' }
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
            // Graph tombstones only identify a message, so they cannot identify its thread.
            if (item['@removed']) continue;
            let message = {
              ...messageFields.parse(item),
              mailboxId,
              folderId: state.folderId,
              messageId: item.id,
              isRead: typeof item.isRead === 'string' ? item.isRead === 'true' : item.isRead
            };
            let { isRead, ...revisionFields } = message;
            let revision =
              item.changeKey ||
              item['@odata.etag'] ||
              item.lastModifiedDateTime ||
              revisionFields;
            const type = 'conversation.message_changed';
            let revisionId = digest(
              JSON.stringify([mailboxId, state.folderId, item.id, revision])
            );
            let eventKey = observeReadRevision(readHistory, revisionId, pageKey, isRead);
            // The first sync reads the whole folder. Report only mail received since it began.
            let isNew =
              state.ready ||
              Date.parse(item.receivedDateTime ?? '') >= (state.startedAt ?? Infinity);
            if (eventKey === null || !isNew) continue;
            let id = `${type}:${eventKey}`;
            changes.set(id, { id, type, message });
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
          operation: 'read Superhuman Inbox conversation changes',
          reason: 'superhuman_microsoft365_inbox_poll_failed'
        });
      }
    }
  })
  .routingMatchers(async ctx => [{ mailboxId: await getMailboxId(new Client(ctx.auth)) }])
  .build();
