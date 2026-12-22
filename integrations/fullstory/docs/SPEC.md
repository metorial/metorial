# Fullstory Integration Specification

## Overview

FullStory is a digital experience analytics platform that captures and replays user sessions on websites and mobile apps. It provides behavioral data insights including session replay, heatmaps, user segmentation, funnels, and metrics to help teams understand and improve digital experiences.

## Authentication

FullStory uses **API key** authentication for its HTTP/Server API.

- FullStory's HTTP APIs use API keys for authentication.
- This API key should be added to the Authorization header for all requests in the format: `Authorization: Basic {YOUR_API_KEY}`
- You can find that by navigating to Settings > Integrations > API Keys within Fullstory.
- API keys have permission levels that control access:
  - **Standard**: Can create and update data (users, events) but cannot view or delete data.
  - **Admin** or **Architect**: The API key must have Admin or Architect level permissions to view or delete data.
- An API Key is bound to the user that creates it. If that user is removed from the account, that API key will stop working.
- All API requests use the `api.fullstory.com` domain. They are automatically routed to the correct data center based on what is configured for your Fullstory account.
- The data center used is included as the first three characters of the API key.

No OAuth2 or other authentication methods are supported for the server API.

## Features

### User Management

Create, update, and retrieve user profiles in FullStory. User data can be created and modified via the Users API. Users can be identified by a FullStory-generated ID or your own external user ID (`uid`). Over time, as an anonymous user is identified across multiple devices and via the server API, they will represent a single "logical" user. A Fullstory-generated user id will remain stable and will be guaranteed to reference the same logical user after that user has been identified. Batch user imports are also supported.

### Event Capture

Event data can be created with the Events API. Send custom server-side events to enrich session data with business context (e.g., loyalty status changes, backend transactions). Events are associated with users and become searchable in FullStory. Each Fullstory account includes a maximum number of server events that can be captured within a monthly or annual cycle.

### Session Retrieval

Retrieve a list of sessions for a user using the Sessions API. Sessions can be looked up by uid or email, and the API returns canonical session IDs, creation timestamps, and replay URLs that can be embedded into support tools or other applications. Current Anywhere: Activation APIs can also return raw session events or AI-ready context data for a known session ID.

### Organization Quotas

Retrieve session and server-event quota usage for the current billing cycle from the Organization API. This helps teams understand API/event ingestion limits before creating additional server-side events.

### Segments

Retrieve information on user segments using the Segments API. Segments are saved groups of users defined by user and event filters. Two types of segment-related data are available: individuals and events. Segment data can be exported for external analysis, with options to scope the export to matching events, pages, or full sessions.

### Data Export

Export user event and page data using the Data Exports API. This allows bulk extraction of behavioral data from FullStory. Export bundles are produced periodically and can be listed and downloaded. This feature typically requires an Admin or Architect API key.

### Privacy and Recording Settings

Fullstory's Audit Trails API provides users with a way to retrieve current settings and historical data related to blocked User Agents and IP Rules, domain capture settings, geographical block rules, element privacy rules, data capture status, console data capture, and Network data capture configuration. This is useful for compliance auditing and governance.

### Annotations

Add annotations to sessions via the API, enabling programmatic note-taking on recorded sessions for collaboration and issue tracking.

### Webhook Endpoint Management

Create, update, list, and delete webhook endpoints programmatically. This API can be used to change the destination URL, configured events, signing secret, and the enabled status of the webhook endpoint.

## Events

### System Interaction Webhooks

Enable the event with an Admin or Architect API key and a paid plan that
supports [system webhooks](https://developer.fullstory.com/anywhere/v1/webhooks/getting-started/).
An endpoint is registered automatically for the connected organization for
the following supported events when the plan exposes them:

- [Note Created (`note.created`)](https://developer.fullstory.com/anywhere/v1/webhooks/list-event-types/note-created/):
  a note was created on a recorded session.

Example `note.created`: `{"orgId":"TN1","id":"798ith22928347","author":"alice@example.com","text":"Modal bug here"}`.

The event ID combines organization, event type, and created resource ID so
retries share an ID. Fullstory does not guarantee delivery order and stops
retrying after 24 hours. Historical events, other system events, and Streams
are not included in this trigger group.

Other event types available to the webhook-management tools can be found in
the [Fullstory event type reference](https://developer.fullstory.com/anywhere/v1/webhooks/list-event-types/).
