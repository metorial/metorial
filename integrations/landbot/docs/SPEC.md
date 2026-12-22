# Landbot API Specification

## Overview

Landbot is a no-code chatbot platform for building conversational experiences across web, WhatsApp, Facebook Messenger, and custom API channels. It provides a visual builder for creating chatbot flows, an inbox for managing conversations with human takeover, and APIs for programmatic control of bots, customers, channels, and messaging.

## Authentication

Landbot uses **API key (token) authentication**. All API requests must include the token in the `Authorization` header.

**Header format:**

```
Authorization: Token YOUR_API_TOKEN
```

**How to obtain the API token:**

1. Log in to your Landbot dashboard at `https://app.landbot.io/`.
2. Click your avatar at the bottom-left corner and select **Account**.
3. Locate the **API token** section and copy your unique token.

**Important considerations:**

- You need a Professional Account to use Landbot's APIs.
- The token is unique per teammate, and will behave according to the permissions granted to that teammate.
- Landbot exposes two distinct APIs, each with their own base URL:
  - **Platform API** (`https://api.landbot.io/v1/`): For managing account resources like customers, channels, bots, agents, and tickets.
  - **APIchat** (`https://chat.landbot.io/v1/`): For submitting inbound messages from an external messaging surface to a Landbot APIchat channel. It uses the channel token from that channel's configuration, distinct from the account token.

## Features

### Customer Management

Retrieve and manage customer (end-user) data. You can look up customers, update their profile fields, assign them to specific bots or agents, unassign conversations, and manage WhatsApp opt-ins (contacts/subscribers). This includes retrieving customer details, assigning a customer to a specified bot, and adding fields to a customer's profile.

### Messaging

Send messages to customers programmatically across channels. Supports sending chat text messages, images, and location links to customers. For WhatsApp, you can send pre-approved message templates with dynamic parameters (header, body, buttons) and manage template retrieval.

`send_customer_text` sends outbound text to a customer ID using the account token. WhatsApp free-form messages require an open 24-hour window; use `send_whatsapp_template` outside that window. `send_message` submits an inbound APIchat message by customer token; it can create a customer when that token is unknown. Latitude and longitude inputs remain strings and are converted to numeric coordinates for the API.

`get_customer_messages` returns the complete transcript without pagination. Message types are open-ended and `message_datetime` is a formatted string; Landbot does not guarantee message order.

`list_customers` supports channel, assigned agent, archive, opt-in, and name/email/phone prefix filters. Its `count` output reflects the provider's total matching count. `update_customer.fields` creates or updates each named field individually, inferring its type from the JSON value. Field names use lowercase letters, digits, and underscores; null values are rejected. Creating an existing field falls back to updating it after HTTP 412.

## API references

- [Platform API](https://dev.landbot.io/api-reference/platform)
- [APIchat API](https://dev.landbot.io/api-reference/apichat-api)
- [Authentication](https://dev.landbot.io/guides/authentication)
- [API contracts and conventions](https://dev.landbot.io/guides/for-ai-agents)

### Channel Management

Retrieve details of specified channels. Channels represent the deployment targets for bots (web, WhatsApp, Messenger, APIChat). You can list channels, retrieve WhatsApp templates, and configure channel-specific settings.

### Ticket Management

Create tickets, update existing tickets, retrieve ticket details, and list all tickets in your account. Tickets are used for tracking customer support interactions.

### Bot Assignment and Flow Control

Assign customers to specific bots and direct them to particular blocks (steps) within a bot flow. You can also unassign conversations from agents to return them to automated handling. This enables resuming a bot flow based on external processes.

### Agent Management

Retrieve and manage agent (teammate) information within your Landbot account. Agents handle human takeover conversations in the inbox.

### WhatsApp Campaigns

Send WhatsApp message templates to contacts via the API, enabling outbound messaging campaigns. Templates must be pre-approved by Meta. You can specify template parameters, language, and control post-send behavior (e.g., assigning to a bot flow after delivery).

- Requires an official WhatsApp channel (not testing channels).
- Contacts must have opted in before receiving proactive messages.

## Events

Enable any trigger in `channel_messages` with an account API token whose teammate can manage message hooks. The [Platform API](https://dev.landbot.io/api-reference/platform/tag/message-hooks/post/channels/channel_id/message_hooks) automatically registers an HTTPS hook for each accessible active channel. A discovery pass scans at most 10 pages of 100 channels. Landbot must include Platform message hooks in your plan; the separate APIchat settings webhook is not used.

After a create timeout, registration checks the channel's hook list for the
generated hook. It adopts a unique hook only when its URL also matches. Hooks
that become visible after this check can require manual removal.

| Trigger | Landbot payload | Output |
| --- | --- | --- |
| `message_received` | Any message except system lifecycle messages of type `event` | `messageId`, `channelId`, `customerId`, `senderType`, `messageType`, `timestamp`, `message` |
| `agent_assigned` | `type: "event"`, `data.action: "assign"` | `messageId`, `channelId`, `customerId`, `agentId` (when present), `timestamp`, `message` |
| `agent_unassigned` | `type: "event"`, `data.action: "unassign"` | Same as `agent_assigned` |

For example, the [documented text delivery](https://dev.landbot.io/guides/webhooks#platform-payload) maps to `message.received` with `channelId: 3440710`, `customerId: 529094641`, `senderType: "customer"`, and `messageType: "text"`. The event ID equals `_raw.uuid`, the same ID Landbot uses on retries.

Landbot sends one message per request and authenticates it with a per-hook `Authorization: Token …` header; no signed timestamp is available. The [delivery guide](https://dev.landbot.io/guides/webhooks) specifies a 10-second acknowledgment deadline, up to six attempts for non-2xx responses, no retries after connection errors or timeouts, and no ordering guarantee. Builder previews and other test conversations do not produce deliveries.
