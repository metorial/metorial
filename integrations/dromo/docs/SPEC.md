# Dromo Integration Specification

## Overview

Dromo is a data import platform that enables applications to accept and process CSV, Excel, TSV, and other spreadsheet file uploads. It is a spreadsheet importer that integrates with web products, helping users match columns, correct errors, perform complex validations, transform values, and upload clean, formatted data. It offers both an embeddable front-end widget and a headless (server-side) API for automated imports.

## Authentication

Dromo uses API keys for authentication. There are two types of keys:

- **Front-end License Key**: Used when embedding the Dromo importer widget in a web application. You need a free license key, which you can get by registering for an account. This key is passed as a `licenseKey` prop to the embedded component.

- **Back-end API Key (License Key)**: Used for REST API and Headless API calls. API requests are authenticated by passing the key in the `X-Dromo-License-Key` header, with requests sent to the base URL `https://app.dromo.io/api/v1/`.

Both keys can be found in the Dromo dashboard. No OAuth flow is required.

## Features

### Headless Imports

The headless API allows running imports entirely via backend calls with no user interface — you programmatically send a file or data payload, specify which schema to apply, and Dromo returns cleaned data via API if everything is valid. If there are issues (e.g., unmapped columns or validation errors), Dromo provides a special review URL where a user can manually resolve the problems.

- The create tool uses a saved `schemaId` and exactly one of `originalFilename` or `initialData`. JSON records are limited to 15 MB. Optional settings, serialized hooks, and import metadata are accepted.
- Files can be fed from anywhere — an SFTP server, an internal data pipeline, AWS S3, etc.
- The Headless API is a premium add-on.

### Import Data Retrieval

Dromo's APIs provide programmatic access to uploads and schemas, enabling automated workflows. You can:

- List completed imports (uploads) with `start`/`end` indices and headless imports with `offset`/`limit` pagination.
- Download processed JSON results with `download_upload` or `download_headless_import`. Successful detail lookups also provide a downloadable result when data is available.
- Retrieve import metadata (filename, user info, timestamps, row counts, download URLs).

### Schema Management

To use Dromo, you define a schema — a list of fields to import. These fields are matched to columns during the import process. You can add validation rules and data transformation hooks to match your data requirements.

- Schemas can be created via code (SDK) or using the no-code Schema Studio in the dashboard.
- Schema tools default omitted field types to `string`, translate `required: true` to Dromo's required validator, and accept serialized schema hooks. Updates replace the complete schema; omitted settings reset to an empty object.

### Data Validation and Transformation

Dromo provides hooks (custom functions) to run custom validations or transformations on each row (or in bulk) during the import process.

- Column hooks and step hooks allow custom logic at different stages (upload, review, post-hooks).
- The `invalidDataBehavior` option supports three modes: remove invalid rows, include them with error flags, or block submission until resolved.
- Dromo supports asynchronous validation, allowing the importer to call your backend during the import process.

### Data Export

The REST download tools retrieve processed results as JSON. Dromo issues temporary signed download URLs; the integration renews them when required.

### Third-Party Integrations

Dromo integrates with services across your existing stack, from Google Drive and Microsoft OneDrive to Slack and HubSpot, and hundreds of others. You can pass import results to services like Google Drive, OneDrive, Dropbox, Slack, and others via Zapier.

## Events

Connect with your existing [Dromo backend API key](https://developer.dromo.io/api-reference/authentication).
There is no webhook or schema setup for these events. The key must be able to
read the organization's uploads or Headless imports, respectively.

| Group | Event keys | Source |
| --- | --- | --- |
| `uploads` | `upload_completed` | [`GET /uploads/`](https://developer.dromo.io/api-reference/uploads/get-all-uploads), currently `PROCESSED` uploads whose `created_date` is recent. Embedded uploads must be available through Dromo's REST API, which requires [`FULL_DATA` backend sync](https://developer.dromo.io/reference/settings/settings). |
| `headless_imports` | `headless_import_completed`, `headless_import_needs_review`, `headless_import_failed` | [Headless imports](https://developer.dromo.io/api-reference/headless/list-headless-imports), currently `SUCCESSFUL`, `NEEDS_REVIEW`, or `FAILED` with a recent `modified_date`. Requires the Headless add-on. |

Example outputs: `{"uploadId":"64b07421-f291-4449-a7d4-0f2e6ab912c4","createdAt":"2023-11-07T05:31:56Z","filename":"my_file.csv","rowCount":30,"importMetadata":{"assetId":"A-1042"}}`
and `{"importId":"94187d21-9820-420f-b08c-a80cbbf52604","status":"NEEDS_REVIEW","filename":"user_data.csv","createdAt":"2023-11-07T05:31:56Z","modifiedAt":"2023-11-07T05:31:56Z"}`.

The upload UUID or `<importId>:<status>` identifies repeat observations.
Each group polls every 15 minutes, scanning up to five 200-record ranges
for uploads created in the previous 12 hours and Headless imports modified in
the previous hour. The listings have no documented stable
ordering or replay cursor. Deletions, transitions between scans, uploads
processed after their creation time falls outside the window, records outside
the scanned ranges, and outages longer than the lookback can result in missed
events. No historical watermark is advanced. Re-entering the same Headless
status can be deduplicated.

Dromo's [native webhooks](https://developer.dromo.io/reference/webhooks)
document dashboard-managed JSON notifications and per-import form-encoded
callbacks but do not document sender verification. The integration uses
authenticated reads instead.
