# Slates Specification for Crisp

## Overview

Crisp is a multichannel customer messaging platform that provides live chat, shared inbox, CRM, helpdesk knowledge base, chatbot, and campaign tools. It is used by all Crisp apps to let operators send messages, access their CRM, and more. The API enables managing conversations, contacts, helpdesk articles, campaigns, operators, and website settings programmatically.

## Authentication

Crisp uses **HTTP Basic Authentication** with an API token keypair (identifier and key). The `X-Crisp-Tier` header must match the token tier: `plugin`, `website`, or `user`.

### How to obtain credentials:

1. Use a plugin token for marketplace/plugin integrations.
2. Use a website token for private single-workspace automations.
3. Use a user token only when a required route is documented as user-tier only.

### How to authenticate:

You can authenticate by adding an Authorization header to all your HTTP calls. The Authorization header is formatted as such: `Authorization: Basic BASE64(identifier:key)`. Also, include the `X-Crisp-Tier` header in your HTTP requests, with the tier value that matches the token.

- **Base URL**: `https://api.crisp.chat/v1/`
- **Headers required**:
  - `Authorization: Basic BASE64(identifier:key)`
  - `X-Crisp-Tier: plugin`, `website`, or `user`

### Scopes:

Scopes only apply to Production tokens. You would use a Production token when running your integration "in the real world". Note that Development tokens are not subject to scopes.

You need to request scopes through the Marketplace submission review process. Whenever requesting scopes, you are prompted to choose its permission level, from read-only, to both read and write, or even write-only.

Scopes follow the pattern `website:<resource>` with read/write permissions (e.g., `website:conversation:messages` with write permissions). The required scopes per API route are listed in the REST API Reference.

### Additional context:

All API operations are scoped to a `website_id`, which identifies the Crisp workspace being accessed. The token lets you access the data of websites that installed your plugin.

## Features

### Conversation Management

List, search, create, and manage conversations (chat sessions). Supports sending and receiving messages of various types (text, files, audio, animations, picker, carousel, events). Conversations can be filtered by status (unread, resolved, assigned, etc.), date range, and search text. Conversations support routing/assignment to operators, tagging with segments, and state management (resolved, pending, unresolved).

### Contact / People Management

Full CRM capabilities including listing, creating, updating, and removing people profiles. Contacts can be searched by name, email, or segments. Supports managing custom data key-value pairs per contact, tracking people events, managing subscription status, and bulk importing/exporting profiles via CSV.

### Helpdesk / Knowledge Base

Create and manage helpdesk articles organized by locale for multi-language support. Initialize, configure, and manage a full knowledge base including article categories and content. Articles can be marked as featured and ordered.

### Campaigns

List and manage marketing campaigns including both one-shot and automated campaigns. Create, retrieve, and delete campaign templates. Campaigns can target contacts filtered by segments and advanced filters.

### Website Management

Create, resolve, update, and delete websites (workspaces). Configure website settings including chatbox appearance, contact information, email preferences, inbox configuration, and operator privacy settings.

### Operator Management

List website operators, list last active operators, flush last active operators, send email to operators. Invite new operators, change operator membership roles, and unlink operators from websites.

### Visitor Tracking

List and count current visitors, pinpoint visitors on a map by geographic coordinates, and get session identifiers from tokens. Supports counting and managing blocked visitors and blocking rules.

### Website Availability

Manage and query the online/offline availability status of the website's support team.

### Analytics

Crisp provides analytics on several levels: Messaging, Contacts, Rating, Campaigns, Helpdesk and Status. Access analytics data programmatically for reporting purposes.

### Identity Verification

Request and redeem identity verification for conversations to verify visitor identity through email or other channels.

## Events

Crisp supports real-time events through two mechanisms: **Web Hooks** (HTTP POST callbacks) and the **RTM API** (WebSocket). The data sent from Web Hooks is exactly the same as received via the RTM API. Those two systems can be used interchangeably to receive real-time events.

There are two types of webhooks:

- **Plugin Hooks**: configured for a plugin through the Crisp Marketplace. They let you receive the same event namespaces available through the RTM API for plugin token tiers. Those Web Hooks are signed, and if a delivery fails it will be attempted again. Recommended for most users.
- **Website Hooks**: configured for a website as private-use Web Hooks. Fewer event namespaces are available. These are not signed and do not retry on failure.

Plugin Hooks include cryptographic signature verification via the `X-Crisp-Signature` header.

### Supported Triggers

For [signed Plugin Hooks](https://docs.crisp.chat/references/web-hooks/v1/),
connect a website subscribed to a Marketplace plugin with
`website:conversation:messages` read access. Complete setup with the website ID
and signing secret before saving or testing the callback URL in Crisp.
`visitor_message` uses `message:send`; `operator_message` uses `message:received`.

Example output: `{"websiteId":"42286ab3-b29a-4fde-8538-da0ae501d825","conversationId":"session_36ba3566-9651-4790-afc8-ffedbccc317f","fingerprint":"163239614854320","sender":"user","messageType":"text","timestamp":1632396148646}`.
The website, event namespace, conversation and fingerprint form the event ID
and deduplication key. Each registration accepts only its configured site,
even when the plugin is installed on multiple sites. The signed event type
supplies the sender direction if the body omits it; conflicting directions
are rejected. Signed deliveries outside a 15-minute window are rejected.
[Crisp's Plugin Hook guide](https://docs.crisp.chat/guides/web-hooks/plugin-hooks/#never-miss-an-event-with-redeliveries)
requires a prompt HTTP 200 without specifying a numeric Plugin Hook deadline;
slow or failed responses can exhaust retries and pause delivery for about a
minute. Unsigned Website Hooks and historical backfill are not supported.

### Session Events

Covers all changes to conversation sessions: availability changes, identity verification, email/phone/address/subject/avatar/nickname updates, participant and mention changes, routing and inbox assignment, state changes (opened, closed, blocked), capability syncing, geolocation, system info, network info, timezone, locale, page views, event tracking, rating, topic changes, and session removal.

### Message Events

Includes message sent, message received, message updated, message removed, compose (typing) indicators for both send and receive, read/unread/delivered/ignored acknowledgements, and unread notification events.

### Campaign Events

Campaign dispatch events when a campaign has been sent.

### Browsing Events (MagicBrowse)

Events for co-browsing requests initiated or rejected by visitors.

### Call Events

Events for calls being initiated (accepted) or rejected (declined) by users.

### Widget Events

Widget action processed results (success or failure).

### Status Page Events

The status page health has changed (either: healthy, sick or dead).

### Plugin Events

Generic channel for plugins. A generic plugin event has been fired. Plugin settings saved.

### People Events

Subscription status changes (subscribe/unsubscribe) and email view tracking events.
