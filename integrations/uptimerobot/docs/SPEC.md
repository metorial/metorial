# UptimeRobot capability specification

The integration supports two explicitly selected connection types: legacy v2 account API keys submitted in form bodies, and current v3 account tokens sent as Bearer authorization headers. Existing connections without a stored version continue to use v2. Account identity validates each connection; account-level read-only credentials support reads, and write access is required for mutations.

| Workflow | Tools | API |
| --- | --- | --- |
| Identity and limits | `who_am_i` | v3 |
| Monitor discovery and settings | `list_current_monitors`, `get_monitor`, `manage_monitor` | v3 |
| Downtime investigation | `list_incidents` | v3 |
| Existing monitor workflows | `list_monitors`, `create_monitor`, `update_monitor`, `delete_monitor` | v2 |
| Account details | `get_account_details` | v2 |
| Notification recipients | `list_alert_contacts`, `create_alert_contact`, `delete_alert_contact` | v2 |
| Public status pages | `list_status_pages`, `create_status_page`, `delete_status_page` | v2 |
| Maintenance scheduling | `list_maintenance_windows`, `create_maintenance_window`, `delete_maintenance_window` | v2 |

All fourteen existing tool keys and field types remain available. The legacy SMS contact input remains accepted but returns a clear unsupported-operation error. Current create/update cover HTTP, keyword, ping, port, heartbeat and DNS types, with pause/start and permanent deletion. Changing monitor type is intentionally unsupported. Lists return the provider's actual pagination metadata; current cursors are extracted only from trusted provider pagination links.

Monitor outputs include monitoring state and settings, excluding credentials, request headers/bodies, API keys and heartbeat URLs. Credential-bearing alert-contact values are redacted, while email contacts retain their address. Status-page creation never silently includes all monitors. Errors preserve provider HTTP status, machine code and rate-limit/retry headers when available, without exposing request secrets. Mutations are never automatically retried.

No bulk/reset operations, incident changes, external notification tests or broader administrative features are included.

Sources: [current API](https://uptimerobot.com/api/v3/), [official OpenAPI](https://cdn.uptimerobot.com/api/openapi.yaml), [legacy API](https://uptimerobot.com/api/legacy/).

## Incident events

The `incident_events` group exposes `incident_started` and `incident_resolved`.
Enable either with a Current API Token, including a read-only account token.
Legacy API Key connections do not emit these events. A separate
[webhook integration](https://help.uptimerobot.com/en/articles/14498593-webhook-integration)
requires Team or Scale and would need to be attached by changing monitor
[alert contact assignments](https://github.com/uptimerobot/terraform-provider-uptimerobot/blob/main/docs/resources/monitor.md);
these events read the incident API and leave those assignments alone.

Example: `{"incidentId":"123","monitorId":456,"monitorName":"Checkout","phase":"resolved","changedAt":"2026-07-01T10:15:00.000Z","startedAt":"2026-07-01T10:00:00.000Z","reason":"HTTP 503"}`.
The event ID combines the incident ID and phase. A first poll or a changed
token creates a checkpoint without backfill. Polls run every 15 minutes with a
one-minute settling delay and require durable state. The [incident query](https://cdn.uptimerobot.com/api/openapi.yaml)
looks seven days before the start of the event window for older incidents that
might have resolved. It cannot recover incidents started before that query range
or removed by retention or monitor deletion.

Each poll reads at most five 200-record pages. Larger scans deliver in batches
and resume the same query on the next poll; the completed checkpoint only moves
when the final page is read. The next scan rereads a 30-minute overlap to catch
late-visible starts and resolutions. Up to 4,000 recent phase IDs are remembered
in addition to normal delivery deduplication. Results that appear outside the
overlap may be missed, and delivery order is guaranteed only within a batch.
