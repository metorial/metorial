# Tableau Integration Specification

## Overview

This integration uses Tableau's REST API to manage common Tableau Cloud and Tableau Server resources. It focuses on practical content and administration workflows: querying content, exporting views, managing users and groups, managing projects and permissions, monitoring jobs, managing favorites, managing current collections endpoints, and handling custom views and data-driven alerts.

The default REST API version is `3.28`, matching Tableau 2026.1 documentation. Classic endpoints use `/api/{api-version}/sites/{site-luid}`. Current collections CRUD and item endpoints use Tableau's per-resource path under `/api/-/collections`.

## Authentication

The integration signs in to Tableau and stores the returned credentials token, site LUID, user LUID, estimated expiration time, auth method, and the normalized connection details (server URL, API version, site content URL) the token was issued for. Tools build their API client from the stored auth output, so requests always target the server that issued the token.

Connection details are collected on each authentication method (not in the deployment config): the server URL is the Tableau base URL (e.g. `https://dub01.online.tableau.com`), and the site content URL is only the site name that appears after `/site/` in the Tableau browser URL (e.g. `mysite`). Inputs are normalized before sign-in — full browser URLs pasted into either field are reduced to the base URL / site name, and an empty site content URL is rejected on Tableau Cloud, which has no default site.

Supported sign-in methods:

- Personal access token (PAT)
- Username and password
- Connected app JWT
- Unified access token JWT by setting `isUat: true`

Tableau credentials tokens expire. Tableau Cloud tokens are documented as valid for 120 minutes, while Tableau Server tokens are typically valid for 240 minutes unless the server setting has changed. The integration records a conservative estimated expiration and can refresh PAT and username/password profiles by signing in again with the stored auth input. Non-refreshable auth methods report a user-facing `ServiceError` if a stored token is already expired.

## Tools

- `get_site_info`: Get current site details.
- `list_workbooks`: List and filter workbooks.
- `manage_workbook`: Get, update, delete, refresh, and tag workbooks.
- `list_datasources`: List and filter published data sources.
- `manage_datasource`: Get, update, delete, and refresh data sources.
- `list_views`: List and filter views.
- `get_view_data`: Export view underlying data as a downloadable CSV file (optional `vf_` filters and `maxAge`).
- `export_view`: Export a view as a downloadable CSV, PNG, or PDF file.
- `manage_custom_views`: List, get, update, delete, and export custom views.
- `manage_users`: List, get, add, update, and remove site users.
- `manage_groups`: List, create, update, delete groups, and manage group membership.
- `manage_projects`: List, create, update, and delete projects.
- `manage_permissions`: Query, add, and delete permissions for supported Tableau resources.
- `manage_jobs`: List, get, and cancel background jobs.
- `manage_favorites`: List, add, and remove user favorites.
- `manage_flows`: List, get, update, delete, and run flows.
- `manage_collections`: List, get, create, update, delete collections, and add, remove, or list collection items.
- `manage_alerts`: List, get, delete, and manage recipients for data-driven alerts.

## Events

Enable `extract_refresh_events` for an administrator of the connected Tableau site. JWT-based connections must grant `tableau:jobs:read`; for ongoing checks, use a connection that can renew its session, such as a personal access token. The trigger checks [Query Jobs](https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_ref_jobs_tasks_and_schedules.htm#query_jobs) every 15 minutes. Tableau's webhook API does not document a signing or verification mechanism for deliveries.

| Trigger | Event type | Job status |
|---|---|---|
| `extract_refresh_succeeded` | `extract.refresh.succeeded` | `Success` |
| `extract_refresh_failed` | `extract.refresh.failed` | `Failed` |

Example event output:

```json
{
  "siteId": "1edc53ac-e247-4870-9fd3-6fad0ce5f84d",
  "jobId": "d281297b-9834-44a1-b71a-a2cab6060df6",
  "jobType": "refresh_extracts",
  "status": "Failed",
  "createdAt": "2018-04-17T23:00:15Z",
  "startedAt": "2018-04-17T23:00:24Z",
  "endedAt": "2018-04-17T23:00:32Z"
}
```

The only reported job types are full and incremental extract refreshes (`refresh_extracts` and `increment_extracts`). Active and canceled jobs are excluded. Event IDs combine server, site, and job ID; overlapping checks suppress repeats. The first check only records the start time and reports nothing; later checks resume in bounded windows with a 30-minute overlap. Only completed jobs that Tableau still lists can be observed. A site with high job volume may need multiple checks to finish one window. If job ordering changes across pages, the check restarts the same window. It does not advance past a window of more than 5,000 jobs, which exceeds the pagination verification limit.

## View Exports

`get_view_data`, `export_view`, and the `manage_custom_views` `export` action first read the view or custom view (`GET .../views/{view-luid}` or `GET .../customviews/{custom-view-luid}`), so missing IDs and missing read access fail immediately. That pre-read only verifies read access: missing export permissions (Download Summary Data or Download Full Data for CSV, Download Image/PDF for PNG and PDF), invalid `vf_<field>` filters, and Tableau render timeouts surface only when the file is downloaded. The tools then return the Tableau export endpoint (`.../data`, `.../image`, or `.../pdf`, with `maxAge`, `vf_<field>` filters, and the image/PDF rendering options as query parameters) as a downloadable file authenticated with the `X-Tableau-Auth` credentials token. Tableau renders the file when it is downloaded, so there is no export size cap; structured output carries only the view ID, format, and MIME type. The stored credentials token is resolved when the file is downloaded, so PAT and username/password connections keep working after the sign-in session is renewed. Self-hosted Tableau Server must be reachable from the public internet for these downloads to work.

## Error Handling

Tool validation failures, auth failures, and upstream Tableau API failures are normalized to `ServiceError` from `@lowerdeck/error`. Upstream failures preserve the HTTP status when Tableau provides one.

## Live E2E

The private live E2E suite lives at `tests/integrations/tableau/tools.e2e.ts`. Stable content IDs can be supplied through `tests/integrations/tableau/fixtures.json`:

- `workbookId`
- `datasourceId`
- `viewId`
- `userId`
- `groupId`
- `customViewId`
- `collectionItemContentLuid`
- `collectionItemContentType`
- `collectionItemContentName`

The suite creates and deletes its own collection for collection CRUD coverage.
