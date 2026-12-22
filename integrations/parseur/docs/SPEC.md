# Parseur API Specification

## Overview

Parseur is an AI-powered document parsing platform that extracts structured data from emails, PDFs, and other documents. It uses templates and AI engines to identify and extract specific fields, then exports the parsed data via webhooks, API, or integrations with automation platforms. It supports ready-made templates for common document types like invoices, resumes, leads, and travel bookings.

## Authentication

Parseur uses **token-based authentication** via API keys.

1. Create a new API key in **Account → API keys** in the Parseur app at `https://app.parseur.com/account/api-keys`.
2. Include the key in the `Authorization` HTTP header with every request to `https://api.parseur.com`:
   ```
   Authorization: <YOUR_API_KEY>
   ```
   The token key should be included in the Authorization HTTP header. Previously the key was prefixed by the string literal "Token", but the prefix is no longer required.
3. You can create restricted API keys with access limited to specific mailboxes. This feature is available on Pro plans and higher only.
4. Keys can optionally have an expiration set in months, which cannot be changed later.
5. The secret key is only shown once at creation time. Copy and store it securely; if lost, create a new key.

If authentication fails, the API responds with HTTP 403.

## Features

### Mailbox (Parser) Management

Mailboxes are the core organizational unit in Parseur. Each mailbox is configured to process a specific type of document. You can create, update, copy, list, and delete mailboxes via the API. When creating a mailbox, you can specify an AI engine, a ready-made template slug (e.g., invoices, leads, travel, resume-cv, food-delivery, real-estate, etc.), and optionally define custom fields.

### Document Upload and Processing

Processing is asynchronous — a successful upload confirms receipt, not that parsing is finished. You can upload binary documents (PDFs, images, etc.) or email/text content. Documents can also be sent by forwarding emails to a mailbox's dedicated email address. After upload, you can list, retrieve, reprocess, skip, copy, or delete documents. Documents go through various statuses: INCOMING (received), ANALYZING (being analyzed), PROGRESS (being processed by AI), PARSEDOK (processed and data available), and others like QUOTAEXC (insufficient credits) or SKIPPED.

Use `upload_file` with a mailbox ID from `list_mailboxes`, the original file name,
and base64-encoded bytes. The response includes the upload's `DocumentID` metadata
value as `documentReference`; this differs from the numeric document ID returned
by `list_documents`. Use `upload_document` for email/text submissions, including
subject, sender, and HTML or plain text content. Mailbox addresses use the
`in.parseur.com` domain, as returned by `get_mailbox` and `create_mailbox`.

Use `copy_mailbox` to submit an asynchronous mailbox copy request. The API returns
a status notification rather than the new mailbox's ID. Call `list_mailboxes`
after a few minutes to find the new copy.

### Data Retrieval

Parsed data can be retrieved via the API in JSON, CSV, or XLS formats. You can list and search documents within a mailbox with sorting and date filtering options (with optional timezone specification). The API also supports custom downloads that can be created, updated, and deleted per mailbox.

The document API returns parsed data as a JSON string. `get_document` and
`list_documents` decode it into the `parsedResult` object; absent results are
returned as null. Date filters use `YYYY-MM-DD`. The tools preserve `created`
as the received timestamp and `modified` as the processed timestamp, falling
back to the received timestamp while processing is pending. MIME type is null
when the document API does not supply it.

## API References

- [Authentication](https://developer.parseur.com/authentication)
- [OpenAPI contract](https://api.parseur.com/openapi.json)
- [Upload emails and documents](https://developer.parseur.com/upload-emails-and-documents-guide)
- [Get a document](https://developer.parseur.com/get-a-document-19984379e0)
- [Copy a mailbox](https://developer.parseur.com/copy-a-mailbox-19932200e0)
- [Parser schema](https://developer.parseur.com/parser-8574587d0)

### Template Management

Templates define how Parseur extracts data from documents. You can list templates within a mailbox, get template details, copy templates between mailboxes, and delete templates. Templates work in combination with AI engines to match incoming documents and extract the configured fields.

### Mailbox Schema

You can retrieve the schema of a mailbox, which describes the fields and structure of the extracted data. This is useful for dynamically building integrations that adapt to the mailbox's configuration.

### Webhook Management

Webhook definitions are account-wide and are enabled independently on each mailbox. The API can create, enable, disable, and delete them. Custom HTTP headers can be used for authentication.

## Events

Connect with an API key that can manage webhooks and read documents in the intended mailboxes, then enable callbacks. The `mailbox_events` group discovers mailboxes from this connection and automatically creates and verifies activation of a separate webhook for each mailbox and applicable event (and each configured table field for table events). Creation binds document events with `parser` and table events with `parser_field`, following the official SDK. There is no manual webhook setup. Do not reuse these webhooks on other mailboxes.

| Trigger | Parseur event | Payload inside `data` |
|---|---|---|
| `document_processed` | `document.processed` | Original parsed JSON object, including nested tables. |
| `document_processed_flattened` | `document.processed.flattened` | Flattened parsed data; only registered for mailboxes with a configured table field. |
| `document_processing_failed` | `document.template_needed` | Failure details when Parseur needs a template. |
| `document_export_failed` | `document.export_failed` | Details of a failed export, including Parseur's notification text. |
| `table_items_processed` | `table.processed` | Array of rows for the configured table field. |

Example output:

```json
{
  "eventType": "document.processed",
  "mailboxId": 123456,
  "documentReference": "1e2e34cba5c678a9012f3e456c789a0f",
  "tableFieldId": null,
  "data": { "order_id": "12345", "total": 199.99 }
}
```

`documentReference` comes from `X-Parseur-Document-Id` and is not the numeric ID returned by `list_documents`. Delivery IDs combine the event name, mailbox ID, table field ID (if applicable), and document reference. Retries and reprocessing use the same ID and can be deduplicated for 24 hours. An export failure repeated for the same document can also be deduplicated within that window.

Registration uses a unique authentication header over HTTPS. After acknowledgment and before dispatch, the connection looks up the document by its webhook reference and checks the document's current mailbox against the registration. This does not require adding metadata fields or reserving table column names. Reattaching the hook to another mailbox can still make Parseur send requests, but deliveries for documents verified to belong to a different mailbox do not produce events. If the document was removed or cannot be read, ownership cannot be verified and no event is dispatched. This check uses one extra API request per delivery and requires callback support for authenticated follow-up lookups.

Parseur does not sign the body or timestamp the request. The document lookup confirms ownership, not the integrity of payload fields or an event's delivery time. An account administrator who can read or change the hook credential is still trusted; the check does not prevent an authenticated replay or prove which configured table emitted same-mailbox data.

If the source mailbox is gone or no longer accessible, cleanup uses Parseur's account webhook API. It deletes only an exact match, including the saved webhook credential. A missing hook is accepted only after an authorized list confirms absence and the saved account has been verified. If there is no accessible mailbox or other matching hook proof, or a key cannot read the account's webhooks, cleanup remains unconfirmed and may need a Parseur administrator.

Parseur expects a response within 30 seconds and retries connection timeouts and HTTP 408, 429, and 5xx up to five times; ordinary 4xx responses and read timeouts are not retried. Callback bodies over 2 MiB are not accepted. Mailbox discovery is capped at ten 50-mailbox pages per scan. Parseur's API rate limit is 5 requests per second per IP with an initial burst allowance of 20.

References: [Webhook delivery](https://developer.parseur.com/webhooks), [event names](https://developer.parseur.com/webhookeventenum-8598270d0), [create](https://developer.parseur.com/create-a-webhook-19932214e0), [enable](https://developer.parseur.com/enable-a-webhook-19932215e0), [delete](https://developer.parseur.com/delete-a-webhook-20038338e0), [document lookup](https://developer.parseur.com/get-a-document-19984379e0), [official webhook SDK](https://github.com/parseur/parseur-py/blob/master/parseur/webhook.py), and [API limits](https://developer.parseur.com/api-rate-limits).
