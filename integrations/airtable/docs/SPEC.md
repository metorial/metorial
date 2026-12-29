Let me fetch the Airtable developer docs for more details on OAuth and webhooks specifications.The Airtable developer docs pages are rendered client-side. Let me fetch alternative sources for OAuth and webhook details.Now let me get the Airtable API scopes list and more detail on the API features.I now have sufficient information. Let me compile the specification.

# Slates Specification for Airtable

## Overview

Airtable is a low-code platform that combines spreadsheet and database functionality, allowing users to create relational databases with a visual interface. It provides a RESTful Web API for programmatic access to bases, tables, records, and metadata, as well as an Enterprise API for administrative operations.

## Authentication

Airtable supports two authentication methods. Legacy API keys were fully deprecated on February 1, 2024.

### 1. Personal Access Tokens (PAT)

For individual use, users should use Personal Access Tokens. Unlike legacy API keys, which have the same access as your Airtable account, you can limit and configure the access of your personal access tokens by selecting the scopes (what endpoints the token can use) and access/resources (which bases and workspaces the token can access) when creating or updating a token.

- **Creation:** To access your PATs, open the developer hub and click "Personal access tokens" under the "Developers" section.
- **Token format:** `patAbCdEfGh1234567.1234567890abcdefghijklmnopqr`
- **Usage:** Include the token as a Bearer token in the `Authorization` header: `Authorization: Bearer YOUR_PAT`
- **Base URL:** `https://api.airtable.com/v0/{baseId}/{tableNameOrId}`
- **Access configuration:** Choose from a single base, multiple bases (even bases from different workspaces), all of the current and future bases in a workspace you own, or all of the bases from any workspace that you own including bases/workspace added in the future.
- Personal access tokens do not expire but can be revoked at any time from the token management page.

### 2. OAuth 2.0 (Authorization Code with PKCE)

OAuth is recommended for third-party integrations.

- **Registration:** Register a new integration at https://airtable.com/create/oauth. You will receive a Client ID and can optionally generate a Client Secret.
- **Authorization endpoint:** `https://airtable.com/oauth2/v1/authorize`
- **Token endpoint:** `https://airtable.com/oauth2/v1/token`
- **PKCE:** Airtable uses PKCE (code_challenge and code_verifier). The code_challenge is sent during authorization, and the original code_verifier must be presented when exchanging the authorization code for an access token. Airtable re-computes and verifies the challenge.
- **Scopes:** Space-delimited list. Common scopes include:
  - `data.records:read` — Read records
  - `data.records:write` — Create, update, delete records
  - `data.recordComments:read` — Read comments
  - `data.recordComments:write` — Write comments
  - `schema.bases:read` — Read base schema
  - `schema.bases:write` — Create/modify tables and fields
  - `webhook:manage` — Create and manage webhooks
  - `user.email:read` — Read user email
- **Resource selection:** During authorization, users can view the third-party requesting access, a list of actions the third party is requesting, and a list of workspaces and bases that an integration can access. Users select which bases or workspaces to grant access to.

## Features

### Record Management

The core feature of the Airtable API. Allows creating, reading, updating, and deleting records in any table within a base. Records can be filtered using Airtable formulas (filterByFormula), which evaluate each record and include it if the result is truthy. Filters can be combined with view parameters. Records can also be sorted by one or more fields and scoped to a specific view. The `typecast` parameter enables automatic data conversion from string values. An `upsert` operation is available to find, create, or update records in a single call.

### Base and Schema Management

You can programmatically create Airtable bases, tables, and fields. Note that some advanced field types such as formulas cannot be created via API. Listing and removing views is also supported programmatically. The schema API allows reading base structure including table names, field names, field types, and view definitions.

### Record Comments

The API allows reading and writing comments on individual records. Requires the `data.recordComments:read` and `data.recordComments:write` scopes respectively.

### Collaborator Management

You can add a single user to a base or a workspace, and update user permissions on a base or workspace.

### User Information

The API provides endpoints to retrieve the current user's ID and, if connected via OAuth, the list of granted scopes. The Enterprise API allows teams to manage their account programmatically outside of the Admin panel UI through actions like managing users, updating access permissions, and managing bases, tables, and views.

### Data Sync (CSV)

The Sync API feature allows users to sync CSV data with up to 10,000 rows per request instead of 10 records per request using the regular create or update records JSON endpoints.

### Enterprise Administration

Available only on Enterprise plans. Provides programmatic access to enterprise-level operations including user management (fetching user info, unsharing users from workspaces/bases), audit logging, and organization-wide settings.

## Events

Enable **Record events** to automatically discover and subscribe to Airtable bases where the connection has creator access. OAuth and personal access tokens need `schema.bases:read`, `data.records:read`, and `webhook:manage`. Discovery checks up to 5,000 bases per scan.

Airtable allows [10 webhooks per base and two per OAuth app per base](https://airtable.com/developers/web/api/create-a-webhook). Eligible connections using the same OAuth app can share one webhook for the same base within their tenant. Each connection still needs the required scopes and access to the base. Other tenants, other apps, or existing Airtable webhooks can still exhaust the provider's limits. Personal access token subscriptions remain separate; cleanup treats a missing webhook as removed only if the same Airtable user can list the base's webhooks and the ID is absent.

- `record_created` emits `record.created` when a record is added.
- `record_updated` emits `record.updated` when a record’s cell values change.
- `record_deleted` emits `record.deleted` when Airtable reports a record deletion. Deleting a table does not synthesize events for its former records.

Each event includes `baseId`, `tableId`, `recordId`, `changedAt`, `transactionNumber`, and `source`. Created records include `recordCreatedAt`; created and updated records include reported values by field ID. For example, an update to `rec00000000000001` may return `cellValuesByFieldId: {"fld00000000000001": "hello world"}`. This is a change payload, not a complete record snapshot. IDs combine the hook, payload sequence, table, record, and change kind, so repeated deliveries have the same ID even when Airtable splits a transaction into multiple payloads.

Webhooks are renewed before their seven-day expiry. Signed notifications prompt reads from Airtable’s change log, and hourly checks pick up changes after dropped notifications. Each idle check uses one Airtable API call per base, about 720 a month, so a Free workspace's 1,000 monthly calls cover only one quiet base. Delivery starts with webhook activation; recovery is subject to Airtable’s seven-day payload retention and may take additional checks during large bursts.

An [Airtable error entry](https://airtable.com/developers/web/api/model/webhooks-payload) does not produce a record event. Other available changes still get delivered. If Airtable invalidates or disables the webhook itself, recreate the record-event subscription for that base. A replacement cannot recover changes Airtable did not record while the webhook was invalid.

See the [Airtable webhook guide](https://airtable.com/developers/web/api/webhooks-overview), [payload API](https://airtable.com/developers/web/api/list-webhook-payloads), and [table change fields](https://airtable.com/developers/web/api/model/webhooks-table-changed).
