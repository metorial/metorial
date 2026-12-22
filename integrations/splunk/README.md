# <img src="https://provider-logos.metorial-cdn.com/splunk.png" height="20"> Splunk

Search, monitor, and analyze machine-generated data such as logs, metrics, and events. Execute searches using Splunk Processing Language (SPL), create and manage search jobs, and retrieve results in JSON, XML, or CSV. Ingest data via the HTTP Event Collector (HEC) in JSON or raw text format. Create and manage saved searches, alerts, and webhook-based alert actions. Manage indexes, data inputs, and knowledge objects such as event types, field extractions, lookups, tags, and macros. Store and query application state using the KV Store with MongoDB-like queries. Manage dashboards, views, users, roles, apps, and server configuration.

## Tools

### Get Search Results

Retrieve the status and results of a previously created search job through Splunk's current v2 search-results endpoint. Returns the job's dispatch state and, if the search is complete, the result rows. Supports pagination with count and offset.

### Control Search Job

Cancel, finalize, pause, resume, or touch an async search job created by Run Search. Use this to clean up long-running searches or keep retained search artifacts alive when results are still needed.

### Get Server Info

Retrieve Splunk server information including server name, version, build number, OS, CPU architecture, and license state. Useful for verifying connectivity and server status.

### List Fired Alerts

List recently fired alerts on the Splunk instance. Returns alert names, trigger counts, and identifiers. Useful for monitoring alert activity.

### List Apps

List installed local Splunk apps. Returns name, label, version, visibility, disabled status, author, and description so users can discover app namespaces for searches, saved searches, and KV Store operations.

### List Users

List Splunk users on the instance. Returns username, real name, email, assigned roles, and default app. Supports pagination.

### List Indexes

List data indexes on the Splunk instance. Returns index name, data type, size, event count, retention settings, and status. Supports filtering and pagination.

### List KV Store Collections

List all KV Store collections within a given Splunk app. Returns collection names, field definitions, and ownership info.

### List Saved Searches

List saved searches configured on the Splunk instance. Returns search name, query, schedule, alert trigger configuration, and alert actions. Supports filtering and pagination.

### Run Search

Execute an SPL (Search Processing Language) query against Splunk. Supports both **oneshot** (blocking, returns results immediately) and **async** (creates a search job, returns a job ID for later retrieval) execution modes. Use oneshot mode for quick searches and async mode for long-running or complex queries.

### Send HEC Event

Send one or more events to Splunk via the HTTP Event Collector (HEC). Supports JSON-formatted events with optional metadata (host, source, sourcetype, index, timestamp). Requires an HEC token configured in authentication settings.

## Events

Enable **Alert Fired** for an exact saved search (owner, app and name). Turn on **Add to Triggered Alerts** in Splunk and use a management connection with access to server information and [fired alert instances](https://help.splunk.com/en/splunk-enterprise/rest-api-reference/10.0/search-endpoints/search-endpoint-descriptions#alerts%2Ffired_alerts%2F%7Bname%7D).

Example: `{"owner":"nobody","app":"search","searchName":"MyAlert","alertId":"rt_scheduler_fire_1351181987","searchId":"rt_scheduler_search","triggeredAt":1351181987,"alertType":"real time","severity":3}`. Retries reuse the server, namespace and fired-alert record ID. Polling starts without backfill, checks every 15 minutes or more, and reads every retained record of the selected search, up to 10,000. Outages, restart or short retention can hide records.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
