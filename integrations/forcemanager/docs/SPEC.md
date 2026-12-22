# ForceManager integration

ForceManager (Sage Sales Management) is a CRM for field sales teams. This integration uses the public v4 API at `https://api.forcemanager.com/api/v4`.

## Authentication

Both API Key and Session Key connections accept the public and private API keys. The keys are exchanged through `POST /login` with `username` and `password`. The returned `token` is sent as `X-Session-Key` on subsequent requests. Existing API Key connections with no stored token perform the exchange before their first request.

API keys are available to administrators under Settings > Integrations > API key management. The public v4 reference does not document a current-user or connection-account identity endpoint. User discovery is available through `get_user`, but a user list does not identify the authenticated principal.

## Capabilities

- Create, retrieve, search, update, and delete accounts, contacts, activities, opportunities, products, calendar entries, and sales orders.
- Create, retrieve, list, update, and delete sales-order lines. `get_sales_order` can include all lines of one order; `get_sales_order_line` supports paginated line discovery.
- Retrieve users and discover branches with stable IDs and localized names.
- Retrieve built-in lookup resources and discover custom value lists. Omit `resourceName` from `get_values` to list custom tables, then pass a table's `databaseName` to retrieve its values.
- Find an entity by its external ID using the entity's documented `extId` filter.

## Requests and pagination

Resource routes use `/accounts`, `/contacts`, `/activities`, `/opportunities`, `/products`, `/calendar`, `/salesorders`, and `/salesordersLines`. The documented sales-order-line creation path is `/salesOrdersLines`.

Advanced filters use the `where` query parameter. Existing tool `query` inputs are passed through as the filter expression, and individual search fields are combined with it. Pagination uses the zero-based `page` query parameter. The API documents an empty array as the end of pagination; continue requesting `nextPage` until it is null. `totalCount` is the number of records in the returned page, rather than a collection total.

Existing activity inputs map to v4 fields: `activityDateTime` to `date`, `activityTypeId` to `typeId`, `isCheckin` to `checkin`, and check-in coordinates to `latitude`/`longitude`. Calendar owner, type, task, and reminder inputs map to `salesRepId`, `typeId`, `task`, and `reminder`. Opportunity probabilities accept percentages in increments of 10 and map to the provider's integer scale from 0 to 10.

## Events

Enable `account_created` or `account_updated` in the `accounts` group with
API credentials that can list accounts. The [v4 OpenAPI reference](https://developer.forcemanager.com/openapi.yaml)
documents hook management but not a verification protocol for incoming
deliveries. No webhook setup is needed. The v4 Accounts API documents SQL-style
`where` filters and descending `order` by an attribute. Each request reads page
zero ordered by account `id`, with the last ID as an exclusive upper bound on
the next request, so records leaving the date window do not shift page boundaries.

The source checks at 15-minute intervals and observes records from activation,
without replaying historical data. It uses windows of at most one hour with a
two-minute settling delay. After twelve pages per check, the next check resumes
the same window at the saved ID. The date window advances only after both the
creation and update scans finish. This requires saved checkpoints.

The API returns current snapshots, not a change log: an update overwritten
before it is read can be lost, and records that become visible late may be missed
if their ID or time has already been scanned. Deletions are not reported. An
account ID, change type, and timestamp identify each event. Sample output:
`{"accountId":15,"name":"Anna",
"change":"created","occurredAt":"2026-03-01T10:00:00Z"}`.

## Official reference

- [API reference](https://developer.forcemanager.com/)
- [OpenAPI document](https://developer.forcemanager.com/openapi.json)
