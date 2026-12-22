# Wati API specification

## Overview

Wati (WhatsApp Team Inbox) is a WhatsApp Business API platform that enables businesses to send and receive WhatsApp messages, manage contacts, run broadcast campaigns, and automate customer communication through chatbots. The WATI CRM API allows businesses to interact with WhatsApp by sending messages, managing contacts, retrieving messages, and integrating with external systems. The API is available for businesses subscribed to the WATI CRM Plan.

## Authentication

Wati uses Bearer Token authentication. Wati API uses OAuth2 as an authorization layer, and every API request must contain an Authorization HTTP header with a token. Access tokens are app and user-specific.

To authenticate:

1. Log in to your WATI account, navigate to API Docs in the top menu, and copy the API Endpoint URL and Bearer Token from the page.

Two values are required:

- **API Endpoint URL**: A tenant-specific base URL in the format `https://live-server-XXXXX.wati.io`. Each Wati account has a unique endpoint.
- **Bearer Token (Access Token)**: Passed in the `Authorization` header as `Bearer <token>`.

Example request:

```
GET https://live-server-XXXXX.wati.io/api/v1/getContacts
Authorization: Bearer <your-token>
```

Important considerations:

- Changing your Wati account password will invalidate your current Bearer Authentication Token.
- The Rotate Token API is used to refresh authentication tokens to maintain secure API access.
- Each token is unique to an account.

## Features

### Messaging

Send WhatsApp messages to customers through multiple message types. You can send a message within an active WhatsApp session or send a file attachment within an active WhatsApp session. You can also send pre-approved WhatsApp template messages, including bulk sending of multiple template messages. Interactive button messages and interactive list messages with selectable options are also supported.

- **Session messages**: Free-form text or file messages sent within a 24-hour window after a user's last interaction.
- **Template messages**: Pre-approved message templates that can be sent anytime. Support dynamic parameters. Can be sent individually, in bulk, or via CSV upload.
- **Interactive messages**: Messages with quick-reply buttons or selectable list options.
- Files can be sent either by uploading directly or via a URL.

### Contact Management

Retrieve a list of contacts stored in WATI, add new contacts, and modify details for existing contacts. Contacts can also be assigned to teams. Contact counts can be retrieved.

### Conversation Management

Manage WhatsApp conversations including retrieving message history for a given phone number. The Assign Operator API allows you to assign WhatsApp chats to a particular operator for better management. Conversation status can also be updated (e.g., open, resolved).

### Campaigns (Broadcasts)

Retrieve campaign data including campaign lists, details by ID, recipients, and campaign overviews. Campaigns allow sending template messages to targeted groups of contacts.

### Message Templates

Manage WhatsApp message templates: retrieve existing templates, create new templates, and delete templates. Templates must be approved by WhatsApp/Meta before they can be used for sending. Template messages can also be scheduled for future delivery.

### Chatbots

List existing chatbots and trigger/start a chatbot for a specific contact or conversation. Chatbot functionality is available on Pro plan and above.

### WhatsApp Account Management

Retrieve information about connected WhatsApp phone numbers, business accounts, and phone number profile details. Supports multi-number setups.

### Media

Retrieve media files associated with messages by file name or message ID.

### Sales Analytics

Access sales pipeline data and lead stage information for tracking WhatsApp-driven sales activities.

### WhatsApp Payments (Private Beta)

Send order detail messages, update order statuses, and retrieve order and payment status information through WhatsApp Pay integration.

### Webhook Management

Create and configure webhooks programmatically via the API, specifying callback URLs and which events to subscribe to.

## Inbound WhatsApp trigger

Enable `message_received` on a connection using the Global
(`https://live-mt-server.wati.io`) or EU (`https://eu-api.wati.io`) REST host. The
workspace token needs `api` or the channel-read (`channelsv3:read` or
`wati_integration:read`), `webhooks:read`, `webhooks:create`, and `webhooks:write`
permissions. Eligible channels, trial limits, and workspace webhook quotas are
enforced by Wati. Subscriptions are created and removed automatically for
discovered WhatsApp numbers with explicit Wati channel IDs. If a number is
removed first, cleanup can still remove a retained subscription by its ID after
checking its callback URL. A missing subscription is confirmed with an
unfiltered list of subscriptions visible to the workspace token, including
disconnected accounts. Shared sandbox numbers, legacy/default-only WhatsApp
setup, other channels, status events, and Astra voice are not included.

The trigger handles Wati's `message` event with `owner: false`. Deliveries are
authenticated using a dedicated verification token in the HTTPS callback URL,
not the workspace API token. The channel ID is checked, or the configured
business number when Wati sends a null channel ID. Wati may deliver out of
order or repeat events. Deduplication uses the channel and Wati message IDs
for 24 hours; this callback protocol does not sign a delivery timestamp.
Disabling the callback does not replay missed messages.

Example abbreviated output:

```json
{
  "channelId": "65b761a8e46b7808776e19b6",
  "conversationId": "68c8d56157578adb12ada249",
  "messageId": "69282478274a880fe782b2d9",
  "messageType": "text",
  "createdAt": "2025-11-27T10:14:16.6268572Z",
  "text": "hello",
  "message": {
    "eventType": "message",
    "id": "69282478274a880fe782b2d9",
    "conversationId": "68c8d56157578adb12ada249",
    "created": "2025-11-27T10:14:16.6268572Z",
    "owner": false,
    "type": "text",
    "text": "hello",
    "channelPhoneNumber": "17435002445"
  }
}
```

See [webhook setup and migration](https://docs.wati.io/reference/webhook-migration-guide),
[channel discovery](https://docs.wati.io/reference/channels_getchannels),
[subscription creation](https://docs.wati.io/reference/createwebhooks),
[subscription read](https://docs.wati.io/reference/getwebhook),
[subscription listing](https://docs.wati.io/reference/listwebhooks),
[subscription removal](https://docs.wati.io/reference/deletewebhook),
[callback token setup](https://docs.wati.io/reference/vercel-chat-sdk), and the
[inbound WhatsApp payload](https://docs.wati.io/reference/message-received).

## Events

Wati supports webhooks that can alert you of messages received, messages sent (Template & Session), and status of the messages sent (Sent/Delivered/Read). Webhooks are configured via the Wati Dashboard or API, specifying a callback URL and selecting event types.

### Inbound Message Events

- **Message Received**: Triggered whenever a user sends a message to your WATI number.
- **New Contact Message**: Triggered when a message is received from a contact that does not yet exist in your WATI contact list.

### Outbound Message Events

- **Session Message Sent**: Triggered when a session (free-form) message is successfully sent.
- **Template Message Sent**: Triggered when a template message is successfully sent.
- **Template Message Failed**: Triggered when a template message failed to be sent by WhatsApp/Meta, including the failure code and message returned by Meta.

### Message Status Events

- **Message Delivered**: Triggered when a sent message is confirmed as delivered to the recipient.
- **Message Read**: Triggered when a sent message is confirmed as read by the recipient.
- **Message Replied**: Triggered when a recipient replies to a sent message.

### Template Lifecycle Events

- **Template Status Update**: Triggered when the approval status of a message template changes.
- **Template Quality Update**: Triggered when the quality rating of a template changes.
- **Template Category Update**: Triggered when the category of a template is updated.

### Account Events

- **WABA Status Review Update**: Triggered when the WhatsApp Business Account status changes due to a review.
- **WABA Account Deleted**: Triggered when a WhatsApp Business Account is deleted.
- **WABA Account Content Updated**: Triggered when the content/profile of a WhatsApp Business Account is updated.
- **Phone Number Quality Update**: Triggered when the quality rating of a connected phone number changes.
- **Phone Number Deleted**: Triggered when a phone number is removed from the account.
