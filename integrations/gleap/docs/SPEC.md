# Gleap Integration Specification

## Overview

Gleap is a customer feedback and support platform for websites and mobile apps. It provides bug reporting, live chat, help centers, surveys, product tours, and AI-powered customer support through embeddable widgets. The platform also offers a REST API for programmatic access to tickets, sessions, messages, help center content, engagements, and project management.

## Authentication

Gleap admin REST requests use Bearer token authentication along with a `Project`
header containing the project ID. The Conversations API used for events only
needs the project-scoped Bearer key.

**Getting Credentials:**

Generate an API key in **Settings > Developer > API keys**. Find the project
ID under **Settings > Project > General**.

**Required Headers:**

Admin REST requests include:

```
Authorization: Bearer YOUR_API_KEY
Project: YOUR_PROJECT_ID
Content-Type: application/json
```

**Base URL:** `https://api.gleap.io/v3` (EU, default) or `https://api.us.gleap.ai/v3` (US). The optional auth `region` field selects the project data region and is stored with the connection. Old connections without a region continue to use EU.

Keep the API key secure and never expose it in client-side code.

## Events

The `conversation_events` group uses [Conversations API authentication](https://docs.gleap.ai/en/articles/719-authentication):
a project admin on Team or higher generates a service-account API key. Provide
the current key, its project ID and region in the existing connection. Older
`grk_` keys work for admin tools only. The project is confirmed from the
[stream config](https://docs.gleap.ai/en/articles/723-realtime-stream); the
integration does not open a stream.

Enable the desired trigger on the connection. The integration
[creates](https://docs.gleap.ai/en/reference/conversations-api/create),
[lists](https://docs.gleap.ai/en/reference/conversations-api/get-s2s-webhooks),
and [removes](https://docs.gleap.ai/en/reference/conversations-api/delete-s2s-webhooks-webhookid)
the project endpoint automatically. Gleap permits five public HTTPS endpoints
per project. Gleap returns the signing secret only at creation. If a
creation response is lost, a new attempt replaces the prior endpoint only
when the exact receiver URL and registration marker match in the project's
webhook list. Ambiguous matches are left untouched. Recovery depends on the
provider making the created endpoint visible in that list.
[Deliveries](https://docs.gleap.ai/en/articles/722-webhooks-and-events)
are signed with a five-minute timestamp tolerance. Gleap expects a `2xx`
within five seconds and makes at most three attempts for retryable failures.
Events may arrive out of order, retries reuse the event ID, and missed events
are not replayed. Conversation deletions due to contact removal or duplicate
cleanup are not all reported. Typing, survey, and legacy ticket webhooks are
not part of this group.

| Trigger | Provider event types |
| --- | --- |
| `conversation_changed` | `conversation.created`, `conversation.updated`, `conversation.closed`, `conversation.reopened`, `conversation.assigned`, `conversation.deleted` |
| `message_created` | `message.created` |
| `workflow_changed` | `workflow.step.presented`, `workflow.completed` |
| `contact_updated` | `contact.updated` |

Outputs include `eventId`, `type`, `projectId`, `apiVersion`, `createdAt`,
`sequence`, and the event's `data`. Conversation and message IDs are surfaced
when included. For example, a `message.created` event can carry
`{"eventId":"evt_1","type":"message.created","projectId":"project_1","apiVersion":"2026-08-01","createdAt":"2026-12-21T18:00:00Z","sequence":42,"conversationId":"cnv_1","messageId":"msg_1","data":{"conversation":{"id":"cnv_1"},"message":{"id":"msg_1"}}}`.

## Features

### Ticket Management

Allows creating, retrieving, updating, and querying support tickets (bug reports, feature requests, support requests). Tickets can be queried by any property on the document, including status, priority, assigned user, and date ranges using comparison operators. Ticket types include BUG, and other feedback categories. Tickets are linked to sessions (contacts/users).

### Session (Contact) Management

Allows creating and managing user sessions that represent contacts or end-users. Sessions store user identity information (userId, email, name) along with custom data attributes. If a session with the same userId already exists, the existing session can be reused.

### Messaging and Comments

Allows adding messages/comments to tickets. Comments support plain text, rich formatted content (structured document format), and file attachments. Messages can be posted as teammate replies or internal notes (using `isNote: true`). The admin API always attributes a new message to the authenticated teammate; its legacy `session` property is accepted but ignored. Plain message text is sent as the documented string `comment`.

### Help Center Management

Provides management of help center content including collections (categories) and individual articles. The read-only `get_article` tool retrieves full stored article content and can include HTML or Markdown. Published-article search uses the help center hostname in `helpCenterDomain`, an optional password for protected help centers, and the requested language. Calls without a hostname retain the legacy project search route, whose availability has not been verified.

### Assignment And Identity Discovery

`get_current_user` returns the authenticated identity without credential fields. `list_project_users` returns project and organization teammates with assignment IDs and roles.

### Engagement Campaigns

Supports creating and managing various outbound engagement types:

- **Banners** — In-app banner messages
- **Chat Messages** — Proactive chat messages
- **Emails** — Email campaigns
- **Surveys** — In-app and outbound surveys
- **Product Tours** — Guided walkthroughs
- **Tooltips** — Contextual UI hints
- **Checklists** — Onboarding or task checklists
- **News** — In-app news/announcements
- **Modals** — Pop-up modals
- **WhatsApp Messages** — WhatsApp outbound messages
- **Cobrowse** — Co-browsing sessions
- **Push Notifications** — Push notification campaigns

### AI Content

Allows managing AI content that powers Gleap's AI assistant (Kai) for automated customer support responses.

### Team Management

Allows managing team members and their roles within a project.

### User and Invitation Management

Supports managing users and sending invitations to new team members.

### Project Configuration

Allows retrieving and updating project-level settings.

### Statistics

Provides access to project analytics and reporting data.

## Events

Gleap supports webhooks that automatically send selected feedback types to a configured endpoint, together with all the important metadata and screenshots. You can choose which feedback types trigger the webhook.

Webhooks are configured through the Gleap dashboard under the Integrations section.

### Feedback Created

Triggers when a new feedback is created. This includes bug reports, feature requests, and other ticket types submitted through the Gleap widget or API. The payload includes ticket metadata and screenshots.

### Feedback Updated

Triggers when feedback is updated. Fires when an existing ticket/feedback item is modified, such as status changes, assignment changes, or comment additions.

### Feedback Deleted

Triggers when feedback is deleted. Fires when a ticket/feedback item is removed from the project.


## Refresh Sources

- [Current official OpenAPI](https://api.gleap.io/api-docs.json), API version 14.0.0, retrieved 2026-10-13.
- [API overview and regions](https://docs.gleap.ai/documentation/server/api-overview).
- [Message creation](https://docs.gleap.ai/api-reference/messages/create-a-new-message).
- [Get current user](https://docs.gleap.ai/api-reference/user/get-current-user).
- [Project members](https://docs.gleap.ai/api-reference/project/get-all-users-for-a-project).
- [Article retrieval](https://docs.gleap.ai/api-reference/help-center-articles/get-an-article).

Existing tool keys and input types are preserved. The package now also exposes `get_current_user`, `list_project_users`, and `get_article`. Provider failures and invalid action combinations return structured service errors. No live-provider verification accompanied this refresh.
