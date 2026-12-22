# Simple Analytics Integration

## Overview

Simple Analytics is a privacy-focused web analytics platform that tracks website visitors without using cookies or trackers, requiring no visitor consent. It is a privacy-friendly and simple alternative to Google Analytics. Built and hosted in the EU, it provides page view analytics, visitor metrics, and event tracking through a JSON-based API.

## Authentication

Simple Analytics uses **API key authentication**. You can authenticate with an `Api-Key` header where the key starts with `sa_api_key_...`. In your account settings you can create this key.

There are two levels of authentication depending on the API being used:

1. **Stats API (read-only, aggregated data):** Only the `Api-Key` header is required. For this API, you need to be authenticated with an API key. If your website is public, you can get the JSON data without credentials.

2. **Export API (raw data):** Authenticate with `Api-Key`; `User-Id` is optional.
3. **Admin API (account management):** Both headers are required. Your account settings show the `sa_user_id_...` value.

**Required headers:**

| Header    | Format                                            | Required For                                        |
| --------- | ------------------------------------------------- | --------------------------------------------------- |
| `Api-Key` | `sa_api_key_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx` | Stats API (private websites), Export API, Admin API |
| `User-Id` | `sa_user_id_00000000-0000-0000-0000-000000000000` | Admin API (optional for Export API)                 |

Both credentials are available in the [Simple Analytics account settings](https://simpleanalytics.com/account).

## Features

### Aggregated Statistics Retrieval

Retrieve the aggregated statistics as seen in the Simple Analytics dashboard. This helps integrate Simple Analytics into your systems — for example, to get KPIs out of your data or embed your data into a customized dashboard.

- Available fields include: pageviews, visitors, histogram (time-series data), pages, countries, referrers, UTM parameters (source, medium, campaign, content, term), browser names, OS names, device types, and median time on page.
- Data can be filtered by page path, country, referrer, UTM parameters, browser, OS, and device type.
- Page filters support multiple paths and trailing wildcards. Contains searches have stricter provider restrictions.
- Exact metadata filters use normalized keys and are combined with AND.
- Histogram data supports intervals of hour, day, week, month, or year.
- Date ranges support relative placeholders like `today`, `yesterday`, and `today-30d`.

### Event Counts

With events in Simple Analytics you can collect counts of certain events. For example, you can record a button click by firing an event.

- Query event totals for specific named events or use `events=*` to retrieve all events.
- Only alphanumeric characters and underscores are allowed in event names. Events are converted to lower case.
- Event names are limited to 200 characters.
- Events can include metadata with typed fields (text, date, bool, int).

### Raw Data Export

Export raw data points (without sampling). Data points are both page views and events combined. Define a date range and it pulls out the data. The response will only include the selected fields.

- `export_raw_data` returns the actual records plus a downloadable JSON file; `export_analytics_file` prepares CSV or JSON downloads without placing file contents in its output.
- `additionalFields` and file export fields can select custom metadata using storage type suffixes.
- Data can be exported for specific hours of a day.
- Exportable fields include timestamps, paths, referrers, UTM parameters, browser/OS info, screen dimensions, country, scroll percentage, duration, and custom metadata fields.
- Data can be filtered to only page views or only events via the `type` parameter.

### Website Management

Manage websites tracked in your Simple Analytics account via the Admin API.

- List all websites associated with your account.
- Add new websites to your dashboard, specifying hostname, timezone, and public/private visibility.
- Assign custom labels to websites for organizational purposes.
- Adding websites requires a Business or Enterprise plan.

## Events

Enable `custom_event_recorded` (`custom_event.recorded`) for the hostname configured on your connection.
Use an API key that can use the site's [Export API](https://docs.simpleanalytics.com/api/export-data-points).

The trigger checks the previous hour every 15 minutes using UTC hourly
exports. It may deliver records from before activation within that hour.
Rows that become visible more than an hour after their recorded time and
rows outside the window after an outage are not recovered. Robot traffic
follows the export's default exclusion. Each hourly response is limited to
2 MiB and a poll is limited to 1,000 events. A poll that exceeds either limit
fails without delivering a partial batch; regular exports are unaffected.
IDs derive from the hostname, timestamp, page path, page-load ID, event name, export UUID, and
occurrence number because export UUIDs alone are not unique.

Example custom event output:
`{"hostname":"example.com","occurredAt":"2026-12-21T23:55:20.200Z","path":"/","pageLoadId":"928e4f2f-1f16-4900-9ad8-0a1965e689a3","eventName":"popup_show"}`.
Pageviews do not emit events. The public API reference does not describe
website-management webhooks or a website change feed.

## Official API References

- [Authentication](https://docs.simpleanalytics.com/api/authenticate)
- [Statistics](https://docs.simpleanalytics.com/api/stats)
- [Raw export](https://docs.simpleanalytics.com/api/export-data-points)
- [Website administration](https://docs.simpleanalytics.com/api/admin)
