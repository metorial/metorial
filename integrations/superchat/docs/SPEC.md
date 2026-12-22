# Superchat API Specification

## Overview

Superchat is a unified messaging platform that allows businesses to send and receive messages across multiple channels — including WhatsApp, Instagram Direct, Facebook Messenger, Telegram, Email, and SMS — from a single inbox. Founded in 2020 and based in Berlin, it is primarily aimed at small and medium-sized businesses for customer communication.

## Authentication

The Superchat API uses header tokens to authenticate requests. You'll need to include a token in the header of your requests.

All API requests require your Superchat API key for security. You can find your API key in the Superchat dashboard under Settings > Integrations > API Key. Include this key in an HTTP header (`X-API-KEY`) for each request.

You have to be logged in as an administrator to view the API token.

The token is currently scoped to have global read and write access. There are no granular permission scopes to configure. API requests have to be made over HTTPS.

The base URL for all API calls is `https://api.superchat.com/v1.0/`.

## Features

### Unified Messaging

The Superchat API abstracts message types and makes them available on all connected platforms. You can send WhatsApp, Instagram, Facebook messages, Emails and the like through one unified endpoint. Supported content types include text, email, WhatsApp templates, and generic templates. Every message sent via Superchat will create or use a contact in your workspace. If you send to a new phone number/email that isn't in your contacts yet, the API will create a contact entry automatically and return its ID in the response.

- WhatsApp enforces a 24-hour messaging window for free-form messages. Outside that window, or when messaging a customer first, you must use a pre-approved WhatsApp Template message.
- For SMS, ensure you have the recipient's mobile number. SMS messages can only contain text content or links.
- To send an email via the API, provide the recipient's email address and your connected email channel. The content usually includes a subject and a body.

### Contact Management

Contacts can be created, retrieved, updated, deleted, and searched. Contacts have handles (phone numbers, email addresses, social media identifiers) and support custom attributes. Contacts can be organized into contact lists and associated with conversations.

### Conversations

Conversations represent message threads with contacts on a specific channel. They can be listed, retrieved, updated (e.g., changing status), and deleted. Conversations can be exported for archival or analysis purposes.

### Message Templates

Templates are pre-approved message formats, primarily used for WhatsApp out-of-window messaging. Each template has a name, a language, and optionally variables/placeholders that you can fill in. Templates can be created, listed, updated, deleted, and organized into folders. Analytics for template engagement are also available.

### Channels and Inboxes

You can list and retrieve connected messaging channels (WhatsApp, Instagram, Facebook Messenger, Telegram, Email, SMS, etc.) and inboxes. Inboxes represent how conversations are routed and organized among team members.

### Labels

Labels can be listed and retrieved to categorize conversations.

### Notes

Internal notes can be created, listed, updated, and deleted within conversations, enabling team collaboration on customer inquiries.

### Files

Files can be uploaded, listed, retrieved, and deleted for use as message attachments.

### Users

You can list workspace users, retrieve individual user details, and identify the currently authenticated user.

### Message Analytics

Engagement analytics can be fetched for messages and templates to track delivery and interaction metrics.

## Events

Enable any trigger from the `workspace_events` group using an administrator API
key from Settings > API. The workspace is resolved via `/me`; a single
[HTTPS subscription](https://developers.superchat.com/reference/post_webhooks)
is created and removed automatically for that workspace. No manual filters
or workspace IDs are required.

| Trigger | Provider events |
| --- | --- |
| `message_events` | `message_inbound`, `message_outbound`, `message_failed`, `message_outbound_delivered`, `message_outbound_read`, `message_inbound_reaction` |
| `contact_events` | `contact_created`, `contact_updated`, `contact_deleted` |
| `conversation_events` | `conversation_opened`, `conversation_done`, `conversation_snoozed`, `conversation_deleted`, `conversation_assignments_changed`, `conversation_labels_changed` |
| `note_events` | `note_created` |
| `channel_events` | `channel_unauthorized` |
| `template_events` | `template_status_changed` |
| `ai_call_events` | `ai_call_completed` |

Events expose `eventId`, `event`, optional `occurredAt`, applicable resource
IDs (message, conversation, contact, channel, note, template), and the complete
provider event in `payload`. For example, a deleted contact event has type
`superchat.contact_deleted` and exposes `output.event: "contact_deleted"` and
`output.contactId` when the contact ID is present. The provider's `pe_…` ID is
the event ID and deduplication key. See the [payload reference](https://developers.superchat.com/reference/webhook-payload-model)
for channel support and field differences; completed AI calls are SIP only.

The [subscription signature](https://developers.superchat.com/reference/webhook-signature)
authenticates the raw request. When a signed event timestamp is present, events
more than 24 hours old or five minutes ahead are ignored; documented events
without a timestamp rely on event-ID deduplication within 24 hours.
[Superchat retries up to five times](https://developers.superchat.com/reference/retry-behavior)
on unsuccessful delivery. There is no historical backfill.

## Implemented API behavior

- Authentication uses `X-API-KEY` and the `/me` response's nested `user` object.
- Message analytics uses `GET /analytics/messages` with repeated `message_ids` query parameters.
- Contact creation sends nullable name/gender values and `id: null` for new handles; list membership sends the required contact-list `id`.
- Pagination reads `next_cursor` and `previous_cursor`; limits are whole numbers from 1 to 100.
- Email message `body` is sent as the API's `text` field. Template messages require `template_id`, and ordered variables are sent as `{ position, value }`. Media messages require an uploaded `file_id`; remote URLs cannot replace the required uploaded file ID. The legacy caption field is forwarded for compatibility, although the current OpenAPI request schema does not document it. Legacy names, language codes, and media URLs remain available input fields with remediation messages.
- `get_message`, `list_conversation_messages`, and `list_contact_attributes` expose message history and custom-attribute discovery.
- `get_file` returns file metadata; it does not download file contents.

## Official references

- [Authentication](https://developers.superchat.com/reference/authentication)
- [Current user](https://developers.superchat.com/reference/get_me)
- [Send a message](https://developers.superchat.com/reference/post_messages)
- [Message analytics](https://developers.superchat.com/reference/get_analytics-messages)
- [Create a contact](https://developers.superchat.com/reference/post_contacts)
- [Get a message](https://developers.superchat.com/reference/get_messages-id)
- [Conversation messages](https://developers.superchat.com/reference/get_conversations-id-messages)
- [Custom attributes](https://developers.superchat.com/reference/get_custom-attributes)
- [Contact list membership](https://developers.superchat.com/reference/post_contacts-contactid-contact-lists)
