# Mezmo Log Analysis

Authentication uses `Authorization: Token` at `https://api.mezmo.com`. Ingestion uses a separate `apikey` at `https://logs.mezmo.com/logs/ingest`. IAM access tokens do not authenticate ingestion.

The supported tools cover log ingestion, paginated search, streaming JSONL downloads, views, preset alerts, boards, exclusion rules, ingestion suspension/resumption, usage and singleton archiving configuration. The board route is `/v1/config/board`. Ingestion status returns `isIngesting`. Suspension requires initialization and confirmation before readback.

Search uses `/v2/export` and retains the provider cursor. Keep range, filters, ordering and size identical across pages. Downloads use `/v1/export` streaming mode, with a provider plan limit. No emailed export branch is exposed.

Usage dimension defaults preserve V1 percentage-of-lines reports. Account usage and optional bytes dimension reports use V2 ISO date queries; public inputs retain Unix seconds. Responses include explicit metric units. Configuration lists include returnedCount without inventing a provider total.

Archiving changes the account-wide storage destination. Only a definite missing configuration selects creation; auth, validation and transient failures remain failures. Storage and alert integration credentials are never included in tool output. Exclusions can discard matching logs, and alerts can send external notifications. A partial-success HTTP 207 ingestion response is an error: some lines may already be stored, so inspect the submitted batch before retrying.

Organization membership, API-key creation, categories and telemetry pipelines are outside the tool surface.

## View alerts

The `view_alerts` source delivers `view_alerted` for a Log Analysis **presence**
alert. Complete the guided webhook setup first, using a single view ID and a
dedicated secret. The connected IAM access token needs `view:read` to discover
views for delivery. Set up the webhook under the view with the desired alert
threshold, frequency, schedule, HTTPS URL, bearer header and JSON template.
Updating a view through the API changes its shared alert channel configuration;
existing views and unrelated channels are not rewritten during setup or removal.

`view.alerted` returns `viewId`, `viewName`, numeric `matches`, and the URL
of the view at its first matching line. For example, an alert for `view-1`
with `"matches": "5"` yields `matches: 5`. Mezmo does not expose a delivery
ID or occurrence timestamp in this template. Each authenticated request has a
separate receipt ID, even when its payload matches an earlier alert. Retries
can therefore deliver duplicates. There is no backfill. Absence and pipeline
alerts are not supported.

See the [webhook setup and template reference](https://docs.mezmo.com/docs/webhook-alert-integration),
[view permissions](https://docs.mezmo.com/api-reference/configuration/list-views),
and [view update API](https://docs.mezmo.com/api-reference/configuration/update-view).

Sources: [API reference](https://docs.mezmo.com/log-analysis-api), [exclusion guide](https://docs.mezmo.com/docs/excluding-log-lines), [service status](https://status.mezmo.com/).
