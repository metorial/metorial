# Postman API capabilities

Authenticate with a Postman API key in the `X-API-Key` header. Requests use
`https://api.postman.com`; keys inherit the user's permissions.

Supported tools cover workspaces, collections, collection forks, pull requests,
environments, mock servers, monitors, incoming collection-run webhooks, comments,
tags, and authenticated user details. `import_openapi` sends a parsed OpenAPI JSON
object to `/import/openapi` and returns created collection IDs and UIDs. Collection
definitions retain collection scripts and protocol behavior during create/update.

The `manage_api` tool uses the deprecated API Builder endpoints with the required
`application/vnd.api.v10+json` Accept header. List and create operations require a
workspace discovered with `list_workspaces`; list returns the next-page cursor.

Monitor runs may return before completion. Use `manage_monitor` with action `get`
to inspect `lastRun`, including the latest job ID, status, and statistics. Incoming
webhooks start collection runs; they are not subscriptions to account events.

Some endpoints depend on the user's plan, role, or region. EU Enterprise API
routing, Spec Hub tools, team administration, secret scanner, billing, and audit
logs are outside this integration's current tool surface.

## Events

Enable the relevant callback with your existing Postman API key. All groups poll every 15 minutes; the first successful poll establishes a baseline without replaying history. Durable polling state is required.

- `audit_event_recorded` reads [team audit logs](https://learning.postman.com/api-docs/api-reference/audit-logs/get-audit-logs/) with an Enterprise Admin or Super Admin key. Output includes `id`, `action` (for example `user.login_password_success`), `timestamp`, `message`, optional `teamId`, and the documented audit `data`. The audit ID identifies the event. The poll overlaps by 30 minutes for late arrivals, reads at most 3,000 rows per window, and rejects scans over that cap or too old for the 180-day maximum. [Retention](https://learning.postman.com/docs/administration/managing-your-team/audit-logs.mdx) may be shorter depending on the plan.
- `monitor_run_completed` watches a monitor selected by ID (find it with `manage_monitor`, action `list`). It returns the monitor and collection/environment identifiers plus the latest completed `run`, including its `status`, `finishedAt`, and available statistics. The ID is the monitor ID and finish timestamp joined with `:`. [The API](https://learning.postman.com/api-docs/api-reference/monitors/get-monitor) exposes only the last run, so runs replaced between polls or during an outage cannot be recovered.
- `collection_updated` watches a collection ID or UID from `list_collections`. It returns `collectionId`, `collectionUid`, `name`, `updatedAt`, and available creation and editor metadata. The ID combines `collectionId` and `updatedAt` with `:`. It uses [the collection's latest metadata](https://learning.postman.com/api-docs/api-reference/collections/get-collection); multiple edits between polls are coalesced, and changes that do not advance `updatedAt` are not reported.

Postman's [custom outbound webhooks](https://learning.postman.com/docs/integrations/webhooks/) document no sender authentication; they are not used by these triggers.

An audit callback is bound to the authenticated user and the team returned by [Postman’s `/me` endpoint](https://learning.postman.com/api-docs/api-reference/users/get-authenticated-user/). If the authenticated team changes, create a new callback for that team. An individual event can still contain a team name without a team ID.

Official references:

- [API overview and authentication](https://learning.postman.com/api-docs/api-reference)
- [OpenAPI import](https://learning.postman.com/api-docs/api-reference/import/open-api-definition)
- [Create a collection](https://learning.postman.com/api-docs/api-reference/collections/create-collection)
- [Get a collection](https://learning.postman.com/api-docs/api-reference/collections/get-collection)
- [Pull request creation](https://learning.postman.com/api-docs/api-reference/collections/create-collection-pull-request)
- [Monitor runs](https://learning.postman.com/api-docs/api-reference/monitors/run-monitor)
- [Legacy API Builder list](https://learning.postman.com/api-docs/api-reference/ap-is/get-apis)
