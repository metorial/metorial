# ZenRows Specification

## Authentication

Connect with a ZenRows API key. Fetch requests use the `apikey` query parameter;
subscription usage and domain discovery use the `X-API-Key` header. No OAuth token
exchange or refresh is required. There are no required connection settings.

## Tools

- `scrape_url`: Fetch a public HTTP or HTTPS URL, with JavaScript rendering,
  residential proxies, sessions, CSS selectors, network capture, output filtering,
  Markdown/plaintext/PDF conversion, screenshots, and forwarded custom headers.
  GET, POST, and PUT are supported; POST and PUT forward the request body to the
  target and can change its state. Screenshots and PDFs provide downloadable
  files while preserving the existing text content, status, and header fields.
- `extract_url`: Fetch structured JSON using `extract=auto`, `native`, or
  `standard`, optionally selecting `parsed` fields with comma-separated names or
  dot paths. `standard` currently covers real estate only. Extraction requires a
  prepared domain; use `list_extract_domains` to discover current coverage.
- `list_extract_domains`: Read the domains prepared for extraction, including
  verticals and the provider's `warm` readiness field.
- `get_usage`: Read subscription usage and plan details for the connected key.
- `scrape_amazon`, `scrape_walmart`, `scrape_zillow`, `scrape_idealista`, and
  `search_google`: Existing specialized routes remain available for compatibility.
  Their current provider availability was not verified; use the documented
  Fetch/Extract tools for current general-purpose scraping workflows.

## Fetch Constraints

Session IDs are whole numbers from 1 to 99999. `wait` is a whole number from 0 to
30000 milliseconds. JPEG quality is a whole number from 1 to 100 and requires
`screenshotFormat=jpeg`. The public numeric input types remain numbers.

Screenshots and PDFs require `jsRender=true` and cannot be combined with
`outputs`. Full-page screenshots and element screenshots are mutually exclusive.
Screenshots do not support country targeting. Other country-targeted requests
require premium proxies or adaptive mode. `autoparse` remains supported for
existing callers, although ZenRows recommends Extract for new structured-data
workflows. HTTP requests use a 180-second timeout.

## Events

Enable **Batch Run Finished** with an API key from a Batch-enabled ZenRows
account and choose an existing regular or scheduled Batch job. The picker
uses the [Batch job list](https://docs.zenrows.com/api-reference/batch/list-batch-jobs).
No webhook or signing key setup is needed. It reads
[run history](https://docs.zenrows.com/api-reference/batch/list-runs-of-a-job-newest-first)
every 15 minutes using `X-API-Key` and emits `run.completed` or `run.failed`.
The event ID is the run ID; recurring jobs have a separate ID for each run.
Example output:

```json
{
  "jobId": "01M4YA1VEQKR8VD0EA3ZBWJ2ZX",
  "runId": "01M4YA1VEQ6MGJZ1R2D2X63ZZG",
  "runSequence": 1,
  "status": "completed",
  "stats": { "total": 1, "completed": 1, "successful": 1, "failed": 0 },
  "updatedAt": "2026-10-14T22:55:43.217627452Z"
}
```

The first successful poll records existing history without backfill. Each poll
reads the 500 newest runs (the list is ordered newest first); older runs are
not checked. Up to 1,000 pending run IDs are retained for seven days after they
were last listed, unless an explicit terminal status clears them sooner.
A run removed before it is read, or one missing beyond the retention period,
can be missed. Stopped and deleted runs do not emit an event. Failed events
omit raw provider failure diagnostics.

The separate [ZenRows webhook](https://docs.zenrows.com/academy/batch/webhooks)
supports signed HTTPS and retries failed deliveries for up to three days.
[Replacing it](https://docs.zenrows.com/api-reference/batch/replace-the-webhook-config)
changes the job's receiver; verification uses an account-wide key whose secret
is only available when generated. Polling leaves the receiver and key unchanged
and does not fetch the run's extracted data.

## Provider Documentation

- [Fetch API reference](https://docs.zenrows.com/fetch/api-reference)
- [Authentication](https://docs.zenrows.com/authentication)
- [Extract setup](https://docs.zenrows.com/extract/setup)
- [Extract endpoints](https://docs.zenrows.com/extract/endpoints)
- [Screenshots](https://docs.zenrows.com/fetch/features/screenshot)
- [JSON response](https://docs.zenrows.com/fetch/features/json-response)
- [PDF responses](https://docs.zenrows.com/fetch/features/pdf)
- [Custom headers](https://docs.zenrows.com/fetch/features/headers)
- [Sessions and HTTP methods](https://docs.zenrows.com/fetch/features/other)
- [Wait parameter](https://docs.zenrows.com/fetch/features/wait)
- [Official OpenAPI document](https://www.zenrows.com/openapi.json)
