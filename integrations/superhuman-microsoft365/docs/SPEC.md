# Superhuman Microsoft 365 Integration Specification

Workflow-oriented Microsoft 365 mail integration built on **Microsoft Graph**. Tools are **conversation-centric** (thread `conversationId`) for inbox triage, context loading, reply drafts, and send/reply—without calendar, contacts, tasks, or generic admin surfaces.

## Authentication

- **OAuth 2.0** (Microsoft identity platform), same pattern as the Outlook provider in this repo.
- **Tenant**: "Work & Personal" signs in through `common` and "Work Only" through `organizations`. The optional `tenantId` config only targets the directory where an administrator grants consent for "Work Only"; it doesn't change the sign-in tenant.
- **Scopes** (mail-focused): `Mail.ReadWrite`, `Mail.Send`, `User.Read`, `offline_access`, `openid`, `profile`, `email`.
- **Tokens**: access token, optional refresh token, optional `expiresAt`.

## Tools

### Search Conversations (`search_conversations`)

Lists messages via Graph (`/me/messages` or folder-scoped), optionally with `$search` or `$filter`, then **groups by `conversationId`** and returns one row per thread (latest snippet, unread count within the scanned sample, attachment hint). **Not a full-mailbox enumeration**: coverage is limited by `scanLimit` (capped at 200 messages). Uses `ConsistencyLevel: eventual` when `$search` is used (Graph requirement).

### Get Conversation Context (`get_conversation_context`)

Loads **all messages** for a `conversationId` using `$filter=conversationId eq '…'` and follows `@odata.nextLink` until exhausted. Optional `includeFullBody` adds full `body` to the projection; default uses previews and metadata only.

### Triage Conversation (`triage_conversation`)

Applies one **action** to **every message** in the thread:

| Action                      | Behavior                                                |
| --------------------------- | ------------------------------------------------------- |
| `archive`                   | `move` each message to well-known folder `archive`      |
| `move`                      | `move` to `destinationFolderId` (id or well-known name) |
| `mark_read` / `mark_unread` | Patch `isRead`                                          |
| `flag` / `unflag`           | Patch `flag.flagStatus`                                 |
| `categorize`                | Replace `categories` array on each message              |
| `delete`                    | Delete each message                                     |

Large threads imply **many sequential Graph calls** (no batching in this package).

### Manage Reply Draft (`manage_reply_draft`)

- `create_reply_draft` / `create_reply_all_draft`: Graph `createReply` / `createReplyAll` → draft `message` in Drafts.
- `update_draft`: `PATCH` draft (subject, body, recipients, importance).
- `delete_draft`: `DELETE` draft message.

### Send Reply (`send_reply`)

- `send_draft`: `POST /me/messages/{id}/send` for an existing draft.
- `instant_reply`: `reply` or `replyAll` with a **comment** body (immediate send; best for short replies).

## Triggers

### Inbox Conversation Message Changed (`conversation_changes`)

Enable **Inbox Conversation Message Changed** on the connected account. The
signed-in Inbox is discovered automatically using existing `User.Read` and
`Mail.ReadWrite` permissions. The trigger checks for additions and updates every
15 minutes with the [Microsoft Graph message delta API](https://learn.microsoft.com/en-us/graph/delta-query-messages)
and emits `conversation.message_changed`; it does not distinguish an added
message from an update, and it does not report removals. Each event describes
one message, not every message in the conversation.

Example output:

```json
{
  "mailboxId": "41d683cb-1d92-4f4f-bbf3-8aedc6dd0f17",
  "folderId": "AQMkADNkNAAAgEMAAAA",
  "messageId": "AAMkADNkNAAASq35xAAA=",
  "conversationId": "AAQkADNkNA",
  "subject": "Holiday hours update",
  "sender": { "emailAddress": { "name": "Dana Swope", "address": "danas@contoso.com" } },
  "isRead": true
}
```

`mailboxId`, `folderId`, and `messageId` are always present. Graph may include
the other fields shown, plus `receivedDateTime`, `lastModifiedDateTime`, and
`webLink`. Use `conversationId` with **Get Conversation Context** when present.
Different revisions and read or unread transitions can emit separate events,
even when Graph leaves the message revision unchanged for a read-state change.
Recent identical read observations are suppressed; retrying the same
checkpoint reproduces the same IDs. Graph message IDs are case-sensitive and
can change when messages move.

The first completed sync establishes a baseline without replaying older mail.
Mail received after that sync begins is still reported.
Busy Inboxes may need several checks to finish the baseline or catch up. The
trigger depends on saved checkpoints; if Graph invalidates a checkpoint, it
establishes a new baseline without backfill. Intermediate revisions may be
coalesced by Graph. Other folders and shared mailboxes are not watched.

## Explicit non-goals

No **custom backend** features: read receipts, team comments, shared links, persistent snooze, or other state that Graph does not own. No calendar, contacts, or To Do tools in this package.
