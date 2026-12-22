# Sendbird Integration Specification

## Overview

Sendbird is a communications platform that provides APIs and SDKs for embedding real-time chat messaging, voice/video calls, and business messaging (notifications) into applications. It allows you to directly work with data resources related to your Sendbird application's chat activities. It also provides a Calls Platform API for interacting with data associated with call activities, and a Desk API for customer support workflows.

## Authentication

Sendbird uses **API token authentication** for its Platform APIs. All API requests must include an API token in the HTTP request header.

### Application-Level API Token (Chat, Calls, Desk APIs)

API requests are authenticated using API tokens from your Sendbird application. You can use the master API token found in your dashboard under Settings > Application > General > API tokens, which is generated when an application is created. The master API token can't be revoked or changed. Using the master API token, you can generate a secondary API token, revoke a secondary API token, or list secondary API tokens.

- **Header name:** `Api-Token`
- **Header value:** Your master or secondary API token
- **Base URL (Chat):** `https://api-{application_id}.sendbird.com/v3/`
- **Base URL (Calls):** `https://api-{application_id}.calls.sendbird.com/v1/`
- **Base URL (Desk):** `https://desk-api-{application_id}.sendbird.com/platform/v1/`

The Application ID is case-sensitive.

The Desk API uses a separate header: `SENDBIRDDESKAPITOKEN`: an API key of your Sendbird Desk is required for Sendbird server to authenticate your API requests.

### Organization-Level API Key (Organization API)

With the Platform API, you can view, create, and manage Sendbird applications, application features, and organization members. Each HTTP request should be authenticated with the organization API key in the request header. The unique API key can be found on the organization owner's dashboard account under Organization settings > API Key. The organization API key can retrieve token information from all client apps.

- **Header name:** `SENDBIRDORGANIZATIONAPITOKEN`
- **Header value:** Your organization API key
- **Base URL:** `https://gate.sendbird.com/api/v2/`

### Required Inputs

- **Application ID**: Unique identifier for your Sendbird application (required for Chat, Calls, and Desk APIs).
- **API Token**: Master or secondary API token for application-level operations.
- **Organization API Key**: Required only for organization-level operations (managing applications, features, members).

## Features

### User Management

Create, update, delete, and list users within your Sendbird application. Users can be issued access tokens or session tokens for client-side authentication. Session tokens are a more secure option because they expire after a certain period whereas access tokens don't. Users can also have metadata and profile information attached.

### Channel Management

Manage two types of channels:

- **Group Channels**: Private or public channels for a defined set of members. Support features like distinct channels, super group channels, and ephemeral channels. Properties include name, cover image, custom type, and access code.
- **Open Channels**: Public channels that any user can enter and participate in, suitable for large-scale broadcasts or live event chats.

Channels can be created, updated, deleted, frozen/unfrozen, and listed. Members can be invited, join, leave, or be removed.

### Messaging

You can send a text message, a file message, or an admin message to a specific channel. You can build messaging functionalities ranging from the essential to the advanced, including features such as message threading, delivery receipts, and emoji reactions. Messages can be updated, deleted, searched, and listed. File attachments of any type are supported.

### Moderation

Sendbird's user moderation features allow you to block, mute, or ban users, or freeze channels, giving you control over who can participate in your community and what they can do.

- **Blocking**: Users can block other users to stop receiving their messages.
- **Muting**: Operators can silence specific users in a channel.
- **Banning**: Users can be expelled from channels for a specified duration or indefinitely.
- **Freezing**: Channels can be paused so only operators can send messages.
- Message moderation tools let you filter the content of messages and block domains, profanity, and images. These tools help to prevent inappropriate content from being shared.
- **Reporting**: Users, messages, and channels can be reported for review.

### Announcements

Send broadcast messages to multiple channels or users at once. Announcements can target specific user segments and can create new channels if needed.

### Voice and Video Calls

Using Calls Platform API, you can directly interact with the different types of resources which represent data associated with call activities in your Sendbird application. Supports direct (1-to-1) calls with dial, accept, and end actions, as well as group calls.

### Customer Support (Desk)

Using Desk Platform API, you can directly interact with the different types of resources which represent data associated with customer support activities in your Sendbird Desk. Manage support tickets, agents, customers, bots, groups, and proactive chats. Includes agent assignment, ticket transfer, and connection monitoring.

### Organization Management

With the Platform API, you can view, create, and manage Sendbird applications, application features, and organization members. This includes creating and deleting applications, copying application settings, managing organization member roles, and viewing audit logs.

### Push Notifications Configuration

Configure push notification settings for your application, including FCM and APNs token management, notification preferences per user and per channel, and push notification templates.

### Data Export and Privacy (GDPR)

Register and manage GDPR data export requests for user messages, channels, and user data to comply with data protection regulations.

## Events

| Group | Trigger | Required selection |
| --- | --- | --- |
| `channel_events` | `channel_created` (`channel.created`) | `channelType`: `group_channels` or `open_channels` |
| `message_events` | `message_sent` (`message.sent`) | `channelType` and `channelUrl` from `list_group_channels` or `list_open_channels` |

Both use the connected Chat application and its master or secondary API token.
Copy the token and case-sensitive Application ID from the same application's
Dashboard settings. During Sendbird's [staged token/host validation](https://sendbird.com/docs/chat/platform-api/v3/prepare-to-use-api#authentication),
a mismatched pair can still return data from the token's application, or fail
with error `400401` where validation is enforced. The Chat listing and history
responses do not identify the application independently. The [application lookup](https://docs.sendbird.com/docs/chat/platform-api/v3/organization/managing-application/get-an-application)
requires a separate organization API key, so these credentials alone cannot
independently verify the pairing.

Sendbird's [Chat webhooks](https://docs.sendbird.com/docs/chat/platform-api/v3/webhook/webhook-overview)
sign with the master API token only. These triggers leave the application's webhook
settings unchanged and read authenticated Chat history instead.

The triggers establish a baseline on their first poll and run every 15 minutes
with a 30-second holdback. They require a persistent checkpoint. A channel event
includes `applicationId`, `channelType`, `channelUrl`, `name`, `createdAt`, and
the channel snapshot. A message result includes `applicationId`, `channelType`,
`channelUrl`, `messageId`, `sentAt`, optional `senderId`, and the message snapshot.
For example, message `273778828` in `sendbird_group_channel_1` has type
`message.sent`, exposes `output.messageId: 273778828`, and uses the application,
channel type, channel URL, and Sendbird message ID as a stable deduplication
identity. Channel IDs additionally include Sendbird's creation timestamp to
distinguish a recreated URL.

[Group channel listing](https://docs.sendbird.com/docs/chat/platform-api/v3/channel/listing-channels-in-an-application/list-group-channels)
uses a creation window. [Open channel listing](https://docs.sendbird.com/docs/chat/platform-api/v3/channel/listing-channels-in-an-application/list-open-channels)
has no creation filter. It reads [newest-created-first](https://community.sendbird.com/t/retrieve-a-list-of-open-channels-in-latest-last-message-order/1284/4)
and stops after validating the full page that reaches the saved creation
boundary; older catalog pages do not count toward the limit. Each poll can read
at most ten 100-channel pages and each [message-history](https://docs.sendbird.com/docs/chat/platform-api/v3/message/messaging-basics/list-messages)
poll at most ten 200-message pages, including threaded replies in both channel
types. If the poll cannot prove it reached its boundary or exhausted the result
within that budget, it leaves the checkpoint unchanged. Repeated cursors,
out-of-order open channels, and failed reads also leave it unchanged. Open
channel pagination is not an immutable snapshot, so concurrent catalog changes
can affect what is visible. Items removed or expired before they are read,
edits, deletes, reactions, and membership transitions are not delivered. The
triggers do not use Calls, Desk, or Business Messaging credentials.
