# CloudConvert integration

The integration exposes 17 tools for CloudConvert API v2. Authentication uses a Bearer API key or the OAuth authorization-code flow with `user.read`, `task.read`, and `task.write`. API keys have no invented expiry. The connection selects production or sandbox; previously saved environment configuration remains supported.

| Tool | Capability |
| --- | --- |
| `convert_file` | Convert a URL-based source using current operation options. |
| `optimize_file` | Optimize a supported file without changing its format. |
| `add_watermark` | Add text or an imported image using native watermark position and opacity fields. |
| `capture_website` | Capture a website with provider-dependent engine options. |
| `generate_thumbnail` | Generate a thumbnail with provider-dependent engine options. |
| `merge_files` | Merge sources into PDF. |
| `extract_metadata` | Create a metadata task and return actual metadata. |
| `create_archive` | Archive multiple URL-based sources. |
| `process_pdf` | OCR, encrypt, decrypt, split, extract, rotate, or create PDF/A with the corresponding native PDF operation. |
| `create_job` | Submit an explicit named task graph with validated dependencies and an optional recovery tag. |
| `get_job` | Inspect an exact job and download its completed export results. |
| `list_jobs` | List one native page, preserving current and next-page state. |
| `list_formats` | Read the current conversion catalog from `/operations`. |
| `get_current_user` | Read the connected account, exact user ID, and available credits. |
| `manage_task` | Get, list, explicitly cancel, retry, or delete tasks. |
| `delete_job` | Delete an exact job and confirm that it is no longer readable. |
| `download_job_files` | Download completed files from an existing job without creating a new job or export. |

Production requests use `https://api.cloudconvert.com/v2`; sandbox requests use `https://api.sandbox.cloudconvert.com/v2`. Production waiting uses the documented synchronous job endpoint. Sandbox waiting polls the documented job endpoint for at most 60 seconds. Waiting does not create another job or automatically retry a task. Unknown or malformed completion states fail with recovery guidance tied to the existing ID.

Job listing uses native `page`, `per_page`, `meta.current_page`, and `links.next`. The legacy `waiting` job filter is retained in the input contract but refused because the current job-list API does not document that filter. Task listing supports the documented task statuses. Missing provider counts, dates, metadata, and credits remain absent rather than becoming fabricated values.

Explicit retry creates a new task ID and can consume credits. Cancellation is restricted to waiting or processing tasks. Task and job deletion require the documented 204 response followed by an independent 404 read. Deletion removes provider task/job data and does not imply a credit refund or erasure of usage history.

Completed `export/url` files are delivered as downloadable files, never inline file contents. Downloads are bounded to 32 MiB per file and 20 files per call, with an optional zero-based file index for larger collections. Temporary exports normally expire after 24 hours. There is no documented renewal operation in this integration. Only CloudConvert storage URLs are accepted; redirects, unexpected file responses, credential reflection, and oversized results fail safely.

## Job Events
Enable `job_events` on a connection with `user.read` and `task.read`. It polls the [Jobs API](https://cloudconvert.com/api/v2/jobs) every 15 minutes using the connected account and environment. The existing auth grants do not request the `webhook.read` and `webhook.write` scopes required for [registered webhooks](https://cloudconvert.com/api/v2/webhooks). The `create_job` tool retains its separate inline notification option.

Triggers: `job_finished`, `job_failed`. An example `job.finished` output is `{"jobId":"9a160154-58e2-437f-9b6b-19d63b1f59e3","status":"finished","tag":"myjob-123","occurredAt":"2026-05-08T07:45:50+00:00"}`. IDs use the dotted event type and job ID.

The first poll establishes a baseline and later polls overlap 15 minutes to tolerate shifting pages and delayed visibility. The scan consumes up to 10 pages of 1,000 jobs, with no checkpoint advance on an incomplete or failed scan. This is snapshot detection, not a complete event stream: jobs removed before the poll are missed, and CloudConvert normally deletes terminal jobs after 24 hours.

## Official references

- [Authentication and sandbox](https://cloudconvert.com/docs/getting-started/introduction)
- [Jobs](https://cloudconvert.com/docs/api-reference/jobs), [tasks](https://cloudconvert.com/docs/api-reference/tasks), [users](https://cloudconvert.com/docs/api-reference/users), and [operation catalog](https://cloudconvert.com/docs/api-reference/operations)
- [Conversion](https://cloudconvert.com/docs/operations/convert-files), [optimization](https://cloudconvert.com/docs/operations/optimize-files), [watermarks](https://cloudconvert.com/docs/operations/add-watermarks), [website capture](https://cloudconvert.com/docs/operations/capture-website), and [thumbnails](https://cloudconvert.com/docs/operations/create-thumbnails)
- [Merging](https://cloudconvert.com/docs/operations/merge-files), [metadata](https://cloudconvert.com/docs/operations/file-metadata), [archives](https://cloudconvert.com/docs/operations/create-archives), and [PDF operations](https://cloudconvert.com/docs/operations/pdf-operations)
- [Imports](https://cloudconvert.com/docs/import-export/import-files) and [exports](https://cloudconvert.com/docs/import-export/export-files)
