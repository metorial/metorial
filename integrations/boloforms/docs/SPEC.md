# BoloForms Integration Specification

## Overview

BoloForms (also branded as BoloSign) is an eSignature and forms platform that allows users to create forms, collect electronic signatures on PDFs and form-based documents, manage templates, and automate document workflows. It integrates with Google Workspace (Sheets, Drive, Forms) and offers API access for programmatic document signing and form management.

## Authentication

BoloForms uses API keys for authentication.

**How to obtain an API key:**

1. Log in to the BoloForms Signature dashboard.
2. Click the **Settings** menu on the left bottom of the dashboard.
3. Navigate to the **API Key** section.
4. Click **Generate API Key** to create a new key.

Alternatively, the API key can be accessed directly at: `https://signature.boloforms.com/settings?type=DEV_SEC&subType=APIKEY&copyKey=true`

**How to use the API key:**

The API key is passed as a custom header `x-api-key` in all API requests. The base URL for the API is `https://sapi.boloforms.com/signature/`.

Example header:

```
x-api-key: YOUR_API_KEY
Content-Type: application/json
```

There are no OAuth flows, scopes, or additional credentials required beyond the API key.

## Features

### Document Management

Retrieve single-signature PDFs (`PDF`) or PDF templates (`PDF_TEMPLATE`) with optional status, archive, date range, and pagination filters. The `workspaceid` header is required and is supplied by the tool's `workspaceId` input. The public API does not document a workspace-discovery endpoint. Pagination uses whole-number pages from 1 to 10000 and limits from 1 to 100. The API sorts by `createdAt`; legacy `filter`, `query`, and `sortBy` inputs remain available for existing callers.

### Send Templates for Signing

Send documents with pre-filled fields and create templates for future use. You can dispatch a PDF or form template for signing by specifying:

- **Signing type**: PDF template or form template.
- **Receivers list**: An array of recipients with name, email, subject, and message for each.
- **Mail data**: Custom subject and message for the signing email.
- **Document ID**: The ID of the template to send.
- You can batch up to 100 recipients in one request.
- PDF template recipients require unique `roleTitle` values that exactly match template roles; recipient names cannot substitute for role titles.
- For PDF templates, `createdDocumentId` is the respondent Mongo ObjectId used as `responseId` by reminder and void operations.

### Retrieve Template Respondents

Fetch information about who has responded to a PDF template, including signer details and status. Supply `templateId`, `respondentDocumentId`, or both. A direct single respondent object is returned in the tool's `respondents` array.

### Retrieve Form Responses

BoloForms handles form submissions without the need for a server. Retrieve form responses by supplying `formId`, `responseId`, or both. `responseId` can be a Mongo ObjectId or a `formResponseId` UUID. A direct single response object is returned in the tool's `responses` array. Pagination applies when listing by `formId` only.

### Send Signing Reminders

Send reminder emails or SMS to pending signers on a PDF or a PDF template respondent document. For `PDF_TEMPLATE`, provide the template UUID as `documentId` and the respondent Mongo ObjectId as `responseId`. The API permits five reminder requests per 15 minutes per API key and rejects requests for signed, void, expired, declined, or deleted documents. Returned data includes reminded and skipped signers.

### Void Signing Documents

Void an in-progress PDF or PDF template respondent document. The template identifier requirements match reminders. Already-voided documents return a successful response. Signed, paid, declined, expired, and deleted documents cannot be voided.

### Download Signed Documents

Completed respondent records may include a finished PDF URL. This integration retrieves the respondent metadata; it does not expose a separate file-download tool.

### Embeddable Signing

BoloSign provides embed documentation allowing you to embed signing workflows directly into your application.

## API References

- https://bolosign-developer-docs.readme.io/reference/getdocuments
- https://bolosign-developer-docs.readme.io/reference/sendtemplateforsigning
- https://bolosign-developer-docs.readme.io/reference/gettemplaterespondents
- https://bolosign-developer-docs.readme.io/reference/getformresponses
- https://bolosign-developer-docs.readme.io/reference/sendreminder
- https://bolosign-developer-docs.readme.io/reference/voiddocument

## Events

Enable `form_response_submitted` in the `form_responses` group and supply the
selected `formId`. The existing API key must be able to read that form's
[response list](https://bolosign-developer-docs.readme.io/reference/getformresponses).
For example:

```json
{"formId":"form_550e8400e29b41d4a7164466","responseId":"64f0a1b2c3d4e5f678901234","submittedAt":"2026-08-01T10:15:30.000Z","answers":{"Full Name":"Jane Doe"}}
```

Events use `<formId>:<responseId>` for identity and deduplication. Best-effort
polling runs every 15 minutes, including the previous hour on the first scan.
It reads up to five 100-response pages. The API does not document stable
ordering, a snapshot cursor, or a time filter. Results outside those pages
or the lookback may be missed; there is no historical backfill or checkpoint.

[BoloSign webhooks](https://bolosign-developer-docs.readme.io/reference/bolosign-webhooks-api-documentation-2)
are dashboard-managed and use `x-bolosign-signature` and
`x-bolosign-timestamp`. Their documented payloads do not identify the
workspace or API-key owner for routing. The integration does not subscribe
to native signing, viewing, or template webhooks.
