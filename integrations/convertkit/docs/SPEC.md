# ConvertKit Integration Specification

## Overview

ConvertKit is now branded as Kit. It is an email marketing platform for creators, newsletters, courses, memberships, and digital products. This integration exposes the practical high-value Kit API V4 surfaces for subscriber management, tags, forms, sequences, sequence emails, broadcasts, purchases, account insights, posts, snippets, segments, and email templates.

The implementation targets Kit API V4 at `https://api.kit.com/v4`. Legacy API V3 is deprecated and is not used for integration business logic.

## Authentication

Kit API V4 supports two authentication modes.

### OAuth 2.0

OAuth is the supported mode for public applications and is required by selected V4 endpoints, including purchase creation.

- Authorization URL: `https://api.kit.com/v4/oauth/authorize`
- Token URL: `https://api.kit.com/v4/oauth/token`
- Refresh URL: `https://api.kit.com/v4/oauth/token`
- Access tokens are sent as `Authorization: Bearer <token>`.
- Refresh responses can rotate both the access token and refresh token.

### V4 API Key

API key authentication is intended for personal account automation and testing. V4 API keys are sent with `X-Kit-Api-Key: <key>`. API key authentication does not grant access to every V4 endpoint, so tools that call OAuth-only endpoints surface upstream authorization failures as `ServiceError`.

## Tool Coverage

### Account

- `get_account`: retrieve account name, plan, primary email, timezone, and sending addresses.
- `get_account_insights`: retrieve creator profile, email stats, or growth stats.

### Subscribers

- `list_subscribers`: list/search subscribers, including tag, form, or sequence filtered subscriber lists.
- `manage_subscriber`: create, update, get, unsubscribe, list subscriber tags, or fetch subscriber stats.

### Tags

- `manage_tags`: list, create, update, tag subscribers, untag subscribers, or list subscribers for a tag.

### Forms

- `manage_forms`: list forms and landing pages, or add a subscriber to a form.

### Sequences and Sequence Emails

- `manage_sequences`: list, create, get, update, delete, or add a subscriber to a sequence.
- `manage_sequence_emails`: list, create, get, update, or delete sequence emails.

### Broadcasts

- `manage_broadcasts`: list, create, get, update, delete, retrieve stats, or list click analytics for broadcasts.

### Custom Fields

- `manage_custom_fields`: list, create, update, or delete custom fields.

### Purchases

- `create_purchase`: create purchase records. This is OAuth-only in Kit API V4.
- `manage_purchases`: list or retrieve purchase records.

### Segments and Templates

- `list_segments`: list saved subscriber segments.
- `list_email_templates`: list email templates.

### Posts

- `manage_posts`: list or retrieve Kit posts.

### Snippets

- `manage_snippets`: list, create, get, update, archive, or restore reusable snippets. Supports inline content snippets and block snippets with HTML document attributes.

## Events

Enable **Broadcast Completed** (`broadcast_completed`, group `broadcast_events`)
on a Kit connection with API access. OAuth and V4 API keys are supported; a
restricted key needs
[`account:read`](https://developers.kit.com/api-reference/accounts/get-current-account)
and [`emails:read`](https://developers.kit.com/api-reference/authentication).
There is no webhook to configure. The event type is `broadcast.completed`.

[Kit's broadcast list](https://developers.kit.com/api-reference/broadcasts/list-broadcasts)
is checked every 15 minutes using `status=completed` and a date range. An
event confirms that the send completed; the reported `scheduledSendAt` is the
broadcast's `send_at`, not its completion time. Example output:

```json
{
  "accountId": 4,
  "broadcastId": 5001,
  "publicationId": 12,
  "subject": "This week's update",
  "scheduledSendAt": "2026-07-29T14:00:00Z"
}
```

In this example the event ID is `convertkit:4:broadcast.completed:5001`.
It is the same when the same account and broadcast appear on a retry or in an
overlapping scan. `publicationId` and `subject` may be null.

The first successful check records the start time without replaying prior
sends. Later checks rescan up to 48 hours before the last finished window and
resume unfinished pages. Only broadcasts with a scheduled send time at or
after the start are eligible. Broadcasts without `send_at`, deleted before
observation, or visible only after their rescan window has closed are not
reported. Recovery after an outage is limited to records Kit still exposes,
and large backlogs can delay delivery. An oversized scan fails instead of
silently dropping records. This trigger requires persistent polling checkpoints.

## Non-Goals

The integration intentionally does not expose every administrative or dashboard-only detail from Kit. Low-value or highly UI-specific dashboard workflows are left out unless they become necessary for agent-driven automation. Downloadable exports are not currently exposed.

## Validation and Error Handling

Tool inputs use top-level `z.object` schemas for MCP/OpenAI tool bridge compatibility. Branching actions are modeled with an `action` enum plus optional action-specific fields and runtime validation.

User-facing validation failures and upstream Kit API failures are surfaced with `ServiceError` from `@lowerdeck/error`.

## Verification

The package includes a schema regression test that serializes every tool input schema with `z.toJSONSchema` and asserts the top-level schema is an object without top-level `oneOf`, `anyOf`, or `allOf`.

Private live E2E coverage lives at `tests/integrations/convertkit/tools.e2e.ts` and covers each tool with safe setup and cleanup. Live E2E should be run only with an appropriate private profile and was not run as part of this update.
