# Microsoft Outlook Integration Specification

## Overview

Microsoft Outlook is a personal information management service from Microsoft, accessible via the Microsoft Graph API. The data includes calendar, mail, and personal contacts stored in a mailbox in the cloud on Exchange Online as part of Microsoft 365, or on Exchange on-premises in a hybrid deployment. Microsoft recommends using Microsoft Graph to access Outlook mail, calendar, and contacts.

## Authentication

Microsoft Outlook uses **OAuth 2.0** exclusively for authentication, via the Microsoft identity platform (Microsoft Entra ID, formerly Azure AD).

### Prerequisites

1. **App Registration**: Register your application in the Azure Portal under Microsoft Entra ID → App Registrations. You will receive a **Client ID** (Application ID) and must generate a **Client Secret** or certificate.
2. **Account Type**: Choose the Outlook auth method that matches the app registration audience. **Work & Personal** uses the Microsoft identity `common` authority, and **Work Only** uses the `organizations` authority.

### OAuth 2.0 Flows

Microsoft Graph supports two access scenarios: **delegated access** (app calls on behalf of a signed-in user) and **app-only access** (app calls with its own identity, without a signed-in user). Delegated permissions (also called scopes) work in the delegated scenario, while application permissions work in the app-only scenario.

- **Authorization Code Flow** (delegated): For apps with a signed-in user.
  - Authorization endpoint: `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize`
  - Token endpoint: `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token`
- **Client Credentials Flow** (app-only): For background services without a signed-in user. Uses `https://graph.microsoft.com/.default` as the scope.

### Required Credentials

- **Client ID**: From your app registration.
- **Client Secret** (or certificate): Generated in the app registration under "Certificates & secrets".
- **Redirect URI**: Configured in the app registration.

### Scopes

Scopes are requested as space-separated values in the `scope` parameter. Common Outlook-related scopes include:

- **Mail**: `Mail.Read`, `Mail.ReadWrite`, `Mail.Send`, `Mail.ReadBasic`, `Mail.Read.Shared`, `Mail.Send.Shared`
- **Calendar**: `Calendars.Read`, `Calendars.ReadWrite`, `Calendars.Read.Shared`, `Calendars.ReadWrite.Shared`
- **Contacts**: `Contacts.Read`, `Contacts.ReadWrite`
- **Tasks (To Do)**: `Tasks.Read`, `Tasks.ReadWrite`
- **General**: `User.Read`, `offline_access` (for refresh tokens), `openid`, `profile`, `email`

With the v2.0 endpoint, you specify the `offline_access` scope to explicitly request a refresh token.

For application permissions (app-only), the same permission names apply but are granted with admin consent and are suffixed with `.All` (e.g., `Mail.Read` becomes `Mail.ReadWrite.All` for application-level access to all mailboxes).

## Features

### Email Management

The API supports accessing data in users' primary mailboxes and in shared mailboxes. You can read, create, update, delete, send, reply to, and forward email messages. Messages can be organized into mail folders (Inbox, Drafts, Sent Items, etc.) and custom folders. Apps can set up Inbox rules to promptly handle incoming messages and reduce email clutter. Apps can get the body of an Outlook message in MIME format, send messages in MIME format, and attach S/MIME digital signatures.

- Messages support categories, flags, importance levels, and conversation threading.
- File attachments of up to 150 MB can be added to drafts and new messages. File and item attachments can be downloaded; reference attachments (links to cloud files) can only be listed.
- The API does not support accessing in-place archive mailboxes.

### Calendar and Events

The Calendar API provides calendar, calendarGroup, event, and other resources that enable you to create events and meetings, find workable meeting times, manage attendees, and more.

- Apps can create, manage, and respond to events. Customers can create individual calendars for work, family, and other purposes, and organize them in calendar groups.
- Events support recurrence, attendees, locations (including room resources), online meeting links, reminders, and attachments.
- Customers can share calendars with one another and give permissions to read, write, or delete calendar contents. They can delegate a calendar to let another user respond to meeting requests on their behalf.
- Most features apply to calendars in personal Microsoft accounts and work or school accounts.
- You cannot programmatically initiate a share or delegate action, only work with existing shared/delegated calendars.

### Contacts

You can use typical CRUD operations for an Outlook contact to create and manage contacts. Contacts can be organized into contact folders, categorized, and flagged for follow-up. The contact entity supports a contact photo.

- The contacts API lets you get contact items of the signed-in user, or of the users who have shared or delegated their contacts to the signed-in user.

### Tasks (Microsoft To Do)

The Microsoft To Do API provides a simple way for people to manage their tasks and plan their day. Tasks are organized in task lists, which can be accessed across To Do clients, Outlook, and Teams.

- Tasks support due dates, reminders, recurrence, checklist items (subtasks), file attachments, categories, and linked resources.
- The legacy Outlook tasks API is deprecated. Use the To Do API instead.

### Focused Inbox and Mail Tips

Apps can integrate with Focused Inbox and @-mentions to let users read and respond to what's relevant to them first. Mail tips can be checked while composing a message to get useful status information about a recipient (such as auto-reply status or full mailbox).

### Send on Behalf / Send As

Exchange Online provides mailbox permissions that allow a user to send mail that appears to be sent from another user, distribution list, group, resource, or shared mailbox. Microsoft Graph supports this feature as well.

- Requires `Mail.Send.Shared` delegated permission or `Mail.Send` application permission.

## Events

Enable one or both **Inbox Changes** triggers on an Outlook connection. The
signed-in user's Inbox is discovered automatically using existing delegated
`User.Read` and `Mail.ReadWrite` permissions. The group checks every 15 minutes
using the [Microsoft Graph message delta API](https://learn.microsoft.com/en-us/graph/delta-query-messages).

| Trigger | Event type | Meaning |
| --- | --- | --- |
| `inbox_message_changed` | `message.changed` | A message was added to Inbox or changed there. Graph does not distinguish the two in this feed. |
| `inbox_message_removed` | `message.removed` | A message left Inbox. This can be a move or a deletion; a removal is not proof of permanent deletion. |

Example `message.changed` output:

```json
{
  "mailboxId": "41d683cb-1d92-4f4f-bbf3-8aedc6dd0f17",
  "folderId": "AQMkADNkNAAAgEMAAAA",
  "messageId": "AAMkADNkNAAASq35xAAA=",
  "conversationId": "AAQkADNkNA",
  "subject": "Holiday hours update",
  "sender": { "emailAddress": { "name": "Dana Swope", "address": "danas@contoso.com" } },
  "isRead": true,
  "receivedDateTime": "2026-10-25T18:39:42Z"
}
```

`mailboxId`, `folderId`, and `messageId` are always present. Graph may include
`lastModifiedDateTime`, `webLink`, and the other message fields shown above.
Removal events typically include only IDs and `removalReason`, when available.
Event IDs are deterministic by mailbox, folder, message, change family, and
revision (for changes). A read or unread transition can have its own event ID
even when Graph leaves the message revision unchanged. Recent identical read
observations are suppressed; retrying the same checkpoint reproduces the same
IDs. Graph message IDs are case-sensitive and can change when a message moves.

The first completed sync establishes a baseline without replaying older messages.
Mail received after that sync begins is still reported.
Busy Inboxes may need several checks to finish the baseline or catch up. The
triggers depend on saved checkpoints; if Graph invalidates a checkpoint, they
establish a fresh baseline without backfill. Intermediate revisions may be
coalesced by Graph; other folders, shared mailboxes, calendars, contacts, and
tasks are not watched.
