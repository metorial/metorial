# OneDesk integration

Create, retrieve, update, and search work items; create and search projects; post messages to existing conversations; create internal users; retrieve organization settings and type labels; discover users and teams; and retrieve a project by external ID.

## Authentication

The recommended connection uses a Public API key sent in the `OD-Public-API-Key` header to `https://app.onedesk.com/rest/public/`. OneDesk's [developer reference](https://onedesk.com/dev/) and [OpenAPI definition](https://onedesk.com/public-api/onedesk-public-api.json) document this API.

The email/password connection remains available for existing legacy workflows. It exchanges credentials for a token and sends the token in request bodies to the existing v2.0 endpoints. Current official legacy documentation was not established during this refresh; these routes are retained for compatibility. New project lookup and user/team discovery, and work-item operations by external ID, require an API key connection.

## Identifiers and types

Organization type endpoints return human-readable `label` values. Use these labels as item, project, and user type names. Teams use external IDs discoverable with `search_teams`. `create_user` creates internal users, rather than customers.

Create operations return external IDs with API key connections. Pass a created work item's ID to `get_item.externalId` or `update_item.externalId`; `itemId` refers to OneDesk's numeric internal ID. Pass a project external ID to `get_project`.

## Search

Detailed filter requests use a whole-number `limit` from 1 to 50 and a non-negative whole-number `offset`. The existing `filters.value` remains a string; an optional `typedValue` supports boolean, number, string-array, or null values. `isCustomField` routes conditions to the custom-field filter list. Unsupported filters reported by OneDesk cause a clear failure instead of returning misleading results. Item searches discover type labels when `itemTypes` is omitted.

## Messages

Messages are posted to an existing conversation external ID. Their visibility follows the conversation; this tool does not create or change conversation visibility.

## Events

Enable the `activities` group with an [Enterprise Public API key](https://kb.onedesk.com/app-od/o-onedesk/d-helpcenter/knowledge-base/1/article/1bebcbd3-e96f-4fe6-8363-aac06cbc6361).
The account owner creates the API user under **Administration > Integrations > API**
using a paid user license. The legacy token cannot read this public endpoint.
The [OpenAPI definition](https://onedesk.com/public-api/onedesk-public-api.json)
documents `POST /rest/public/activities/filter/details`, and the
[activity catalog](https://kb.onedesk.com/app-od/o-onedesk/d-helpcenter/knowledge-base/1/article/4f6367e4-3d9e-4cd4-8d05-1b9472af9bfe)
defines `created work item` and `created project`, exposed as `work_item_created`
and `project_created`. No signed webhook setup is documented for this source.

Polling runs every 15 minutes with a two-minute read lag and a durable
checkpoint, with up to five 50-row requests per run. Dense time windows are
split until they fit in one response; the narrowed window size is retained
when the 30-day retention edge moves. Older gaps cannot be recovered, and
more than 50 activity rows in a single millisecond block the checkpoint until
the results fit or that timestamp expires. Polling does not replay activity
before activation. The activity type and external item ID form the event ID. The
output includes `activityType`, `creationDate`, `itemExternalId`, and item name,
type, project ID, and author ID when supplied. For example:
`{"activityType":"created project","creationDate":"2026-12-21T18:00:00Z","itemExternalId":"364491f4-0000-0000-0000-cb0e42b1db19","itemName":"Launch"}`.

## Verification scope

This refresh checks requests and result handling against the published API definition and verifies the local build. It does not establish live account acceptance or legacy token lifetime behavior.
