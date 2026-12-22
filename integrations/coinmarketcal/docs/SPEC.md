# CoinMarketCal

Search cryptocurrency events, inspect event details, discover coins and category
IDs, track event cancellations, and read API usage through the current V2 API.

## Authentication and migration

Create a V2 API key in the [developer dashboard](https://coinmarketcal.com/developer/dashboard/keys).
Requests send it as `x-api-key` to `https://api.coinmarketcal.com/v2`.
Keys do not expire; revoke or rotate them in the dashboard. No OAuth refresh is needed.

[API V1 was retired on July 14, 2026](https://coinmarketcal.com/developer/docs/migration-v1).
Existing V1 keys must be replaced with V2 keys. The saved `api_key` authentication
method and `token` value remain compatible with existing connections, but a V1
credential does not become a V2 credential automatically.

The legacy `search_events`, `list_coins`, and `list_categories` tools remain
registered as deprecated with their original V1 routes and contracts. Use
`list_events`, `search_coins`, and `list_event_categories` for current data.
V2 returns string event/category IDs, plain string titles/descriptions, and
cursor pagination. It has no direct replacement for V1 votes, views, translations,
or the `showOnly` filter; these values are not invented in V2 results.

## Tools

| Tool | Endpoint | Purpose |
| --- | --- | --- |
| `list_events` | `GET /events` | Filter one page by coin/category/date/keyword/impact |
| `get_event` | `GET /events/{id}` | Retrieve an event from its string ID |
| `search_coins` | `GET /coins` | Search name/symbol and discover canonical slugs |
| `get_coin` | `GET /coins/{slug}` | Retrieve a coin and coverage metadata |
| `list_event_categories` | `GET /categories` | Discover category slugs and upcoming counts |
| `get_usage` | `GET /usage` | Read the authenticated plan and monthly quota |
| `list_event_cancellations` | `GET /events/cancellations` | Reconcile removed events in a saved calendar |

## Pagination and dates

Event and cancellation pages allow 1–100 records; coin pages allow 1–200.
Defaults are provider-owned: 20 events, 50 coins, or 100 cancellations.
Pass `meta.cursor` into the next request with the same filters. A null cursor
marks the last page. Categories are not paginated.

Display an event's `displayedDate`. When `isEstimated` is true, its machine
`date` is a deadline or window boundary rather than an exact scheduled time.
The date range and available history are restricted by the active plan.

## Plan-dependent access

Category discovery/filtering requires Standard or higher. Event descriptions
are null on Free, and categories are omitted on Free. Impact is null on
Free/Standard, a band on Pro, and numeric on Elite or higher. Source proof
and impact commentary require Pro or higher; precise impact filters and
sorting require Elite or higher. Coin rank and plan-gated impact metrics may
be null. Quota/remaining values may be null for unlimited Enterprise contracts.

V2 responses preserve these distinctions. Provider errors are surfaced with
their HTTP status and message rather than reported as empty results.
An event lookup can return 410 for a recent permanent removal, or 404 for
unknown, unpublished, or out-of-window events. Cancellation records cover
the recent 90-day window; reconcile at least once in that period.

## Scope

This integration provides read-only tools. It does not create or change the
editorial catalog. Elite-only exports are outside this tool set. The API documents no current-user/profile endpoint;
`get_usage` exposes the authenticated plan and quota without inventing identity.

## Crypto calendar events

Enable the `calendar_events` group using a V2 API key from an Elite or Enterprise
workspace. The endpoint must be created in the developer dashboard because the
public API does not expose webhook registration. Restrict the registration to
the intended credential from that workspace. Save the endpoint-specific signing
secret and the SHA-256 fingerprint of the connected V2 API key before enabling
the provider endpoint. The setup instructions show how to generate the
fingerprint locally without sharing the key; repeat setup if the key changes.
The events refer to the shared editorial catalog, but the signed envelope
contains no workspace or endpoint ID. The per-endpoint secret authenticates
the delivery and the fingerprint limits routing to the enrolled credential.

| Trigger | Provider event type |
| --- | --- |
| `event_created` | `events.created` |
| `event_updated` | `events.updated` |
| `event_cancelled` | `events.cancelled` |
| `high_impact_event` | `events.high-impact` |

Example cancelled output: `{"deliveryId":"evt_dlv_9f2c4e7a1b3d","eventId":"48291","slug":"ethereum-pectra-upgrade","title":"Ethereum Pectra Upgrade","deliveredAt":"2026-02-12T14:22:08.412Z"}`.
The other triggers include the current `event` snapshot; `confirmed: false`
means a temporary unpublish. High-impact fires once at the first score of at
least 7.5 and does not apply to conferences. The signed delivery ID is stable
on retry; the calendar event ID can appear in many deliveries. Deliveries
require a `2xx` response within 10 seconds and retry at most five times, after
1 minute, 5 minutes, 30 minutes, 2 hours, and 6 hours. The integration checks
the signed `deliveredAt` against a 24-hour retry allowance with five minutes
of clock skew in either direction. Continuous failures may pause the endpoint.
Use `list_event_cancellations` at least once every 90 days to recover missed
removals.

## References

- [API reference](https://coinmarketcal.com/developer/docs)
- [Authentication](https://coinmarketcal.com/developer/docs/authentication)
- [Events](https://coinmarketcal.com/developer/docs/events)
- [Webhooks](https://coinmarketcal.com/developer/docs/webhooks)
- [Coins](https://coinmarketcal.com/developer/docs/coins)
- [Categories](https://coinmarketcal.com/developer/docs/categories)
- [Usage](https://coinmarketcal.com/developer/docs/usage)
- [Errors](https://coinmarketcal.com/developer/docs/errors)
- [OpenAPI contract](https://coinmarketcal.com/developer/docs/openapi.json)
