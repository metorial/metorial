# Proofly integration

Proofly provides social proof widgets, campaign controls, notification statistics, and collected lead data.

## Authentication

Use an API key in the `X-Api-Key` header. The key is available on the [developers page](https://proofly.io/developers) when signed in. The base URL is `https://proofly.io/api`. The API can report failures through an `ok: false` envelope even when the HTTP request succeeds. Token connections do not use OAuth or refresh tokens; configuration has no additional fields.

## Tool surface

| Tool | Operation |
| --- | --- |
| `get_user_info` | Read `/user`: account identity, registration date, login count, impression usage, pixel key and debug flag. |
| `get_activity_logs` | Read `/activity`: activity type, timestamp and IP address. |
| `list_campaigns` | Read `/campaigns`: campaign IDs, names, domains, enabled state and creation timestamps. |
| `get_campaign_notifications` | Read `/campaign/{campaign_id}`: notification IDs, settings, enabled state, creation timestamps and statistics. |
| `get_notification` | Read `/notification/{notification_id}`: return the provider's notification details without imposing an undocumented response model. |
| `toggle_campaign` | Send `PUT /campaign/{campaign_id}` to invert campaign state. This is a toggle, so repeating a request can undo the previous result. |
| `get_notification_data` | Read `/data/{notification_id}`: captured input, visitor details, location and collection time. Original collected data is retained. |
| `create_conversion` | Retain `POST /notification/{notification_id}/conversion` for existing callers; the current official reference does not document this endpoint. Require an explicit `ok: true` acknowledgment. |

Start with `list_campaigns`, then call `get_campaign_notifications` for a selected campaign. Use the returned notification ID for notification details or captured data.

The [API reference](https://proofly.io/developers) documents `{ ok, status, data }` envelopes. The [REST API guide](https://proofly.io/helpdesk/proofly-rest-api) also lists single-notification retrieval and `POST /data/{notification_id}` lead ingestion. It does not publish the lead-ingestion request or response model, so that route is not used as a speculative replacement for conversion creation.

## Notification data events

Enable `notification_data_created` in the `notification_data` group and select a
campaign and a notification that collects leads or conversions. Discovery uses
Campaigns GET and Campaign GET. The first successful watch verifies membership
and records rows already visible in Data GET without emitting them. Later
checks run every 15 minutes using the connected API key.

The `notification.data_created` event contains the campaign and notification
IDs, a `dataKey`, `dataType`, recorded `collectedAt`, available page and location
fields, and submitted `data`. Example:
`{"campaignId":"464014","notificationId":"745613007","dataType":"collector","collectedAt":"2025-01-01 10:00:00","data":{"input":"info@example.com"}}`.
Proofly does not document a row ID, so the watch identifies rows by their
content, ignoring JSON object key order. Identical rows share an event ID;
changed row content can look like a new entry.

The watch requires saved polling state and keeps the newest 1,000 row
identities. At capacity, older rows outside that boundary may be missed.
Proofly documents no pagination or retention guarantee for Data GET; rows
removed before a check cannot be recovered. The documented free-tier rate
limit is 10 requests/minute; multiple watches share the account allowance.

## Boundaries

No outgoing webhook trigger or registration lifecycle is exposed. [Incoming conversion webhooks](https://proofly.io/helpdesk/push-conversions-with-webhooks) deliver data into Proofly, not to this watch. No file download or export endpoint is exposed by these tools.

Optional metrics remain absent when the provider does not return them. Missing resource IDs and malformed list responses fail with a structured error rather than becoming placeholder IDs or empty results. Existing tool keys and input/output field types are preserved.

Free accounts are documented as allowing ten API requests per minute. No automatic retry is added, particularly for campaign toggles or conversion writes. Runtime behavior requires a separate live verification pass.
