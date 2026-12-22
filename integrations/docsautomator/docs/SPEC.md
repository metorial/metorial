# DocsAutomator Integration

## Overview

DocsAutomator is a document automation platform that generates PDFs and Google Docs from data using Google Docs or PDF templates with placeholder-based data mapping. It is a flexible no-code document automation tool based on Google Docs that natively integrates with data sources like Airtable, Glide, Noloco, ClickUp, and more, as well as offers a flexible API. The output is PDF and optionally a Google Doc. It also supports e-signature workflows.

## Authentication

DocsAutomator uses API keys for authentication. The API key is passed as a Bearer token in the Authorization header in the format `Authorization: Bearer YOUR_API_KEY`.

You can find your API key at Settings > Workspace > API in your DocsAutomator account.

The base URL for all API requests is `https://api.docsautomator.co`.

## Features

### Document Generation

Triggers document creation as a POST request. Multiple data source patterns are supported: passing data directly via the API, fetching from an Airtable record via record ID, fetching from a Google Sheets row via row number, fetching from a ClickUp task via task ID, or generating a one-off document by providing a Google Doc template URL and data directly without a saved automation.

- The `docId` (automation ID) identifies which automation/template to use.
- A `data` object contains key-value pairs mapping to template placeholders.
- For one-off documents, provide `docTemplateLink` instead of `docId`.
- Supports sync and async modes, webhook callbacks, and queue management.
- Set `async` to return a job ID immediately; completed jobs expose document details from the API's `result` object.
- Google Sheets requests send `googleSheetsRowNumber` as the API's `rowNumber` field.
- Set `skipEsign` to generate a draft without sending signing invitations.
- You can check job status and view queue stats.

### Automation Management

The API offers endpoints to perform all CRUD actions on automations (create, read, update, delete) as well as listing placeholders of documents, copying a Google Doc template with code, and more.

- List all automations associated with the account.
- Create, update, and delete automations.
- Duplicate automations.
- List placeholders in an automation, including all placeholders for the main document and line items.
- Duplicate Google Doc templates.

### E-Signatures

DocsAutomator supports collecting legally binding e-signatures on generated documents. Through the API, you can manage signing sessions, links, and audit trails.

- Supports unlimited signers using incrementing field tags.
- The signing portal is fully responsive with touch-based signature capture.
- Sessions remain pending/in progress until expiration.

### Output Options

Documents can be output as PDFs, saved to Google Drive, sent via email, merged with existing PDFs, and trigger webhooks — all automated.

- Generated documents return a download URL for the PDF.
- Generated and signed PDFs are available as downloadable files. The automation's retention setting governs how long provider-hosted PDFs remain available; signing automations use no expiration.
- Optionally keep a Google Doc version for further editing.

### Email Checks

Use `send_test_email` with an automation ID from `list_automations` and a recipient email address to test the automation's email settings. DocsAutomator limits this operation to 25 emails per hour per automation.

## Events

Enable the `automation_events` group for an automation that the connection's workspace API key can list. An editor sets up the [Webhook action](https://docsautomator.co/docs/features/actions-after-document-generation/notify-webhook) on that automation. Finish registration before saving or testing the URL. Add the automation ID and the generated per-registration secret as the instructed custom headers. Remove the action in DocsAutomator to stop delivery.

| Trigger | Provider event types |
| --- | --- |
| `document_created` | `document.created` |
| `approval_changed` | `document.approval_rejected`, `esign.approval_requested`, `esign.approval_approved`, `esign.approval_rejected` |
| `signing_session_created` | `esign.session_created` |
| `signer_signed` | `esign.signer_signed` |
| `signing_session_completed` | `esign.session_completed` |
| `signing_session_declined` | `esign.session_declined` |
| `signing_session_expired` | `esign.session_expired` |
| `signing_email_outcome` | `esign.email_sent`, `esign.email_failed` |

Events expose the automation ID, provider event name, status, applicable session or document metadata, and webhook parameters. For example: `{"automationId":"auto123","event":"esign.session_completed","sessionId":"session123","status":"completed","closeType":"acceptance"}`. Event fields omit PDF, signed PDF, and Google Doc links. [Anyone with a DocsAutomator download link can open the file](https://www.docsautomator.co/privacy-policy/), and [signed PDFs do not expire automatically](https://docsautomator.co/docs/features/pdf-expiration-storage). Use the signing session tool for signing links. See [signing and acceptance payloads](https://docsautomator.co/docs/features/docsautomator-esign#webhook-integration) and [email delivery outcomes](https://docsautomator.co/docs/features/docsautomator-esign/email-delivery-outcomes).

IDs combine the automation and provider event type with the available run, document, session, signer, or email identity. If the provider gives no ID or timestamp for a failed send, identical payloads count as the same delivery. Custom headers authenticate the sender configuration, but DocsAutomator does not document request signatures, a replay timestamp, or a retry guarantee for the plain Webhook action. Deliveries are not backfilled. Email acceptance is not evidence that the recipient received the message. Session expirations more than seven days overdue do not emit a webhook.
