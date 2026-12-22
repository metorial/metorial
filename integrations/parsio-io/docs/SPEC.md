# Parsio.io Specification

## Authentication

API-key authentication uses the `X-API-Key` header with the key from
https://app.parsio.io/account. API base: `https://api.parsio.io`. Missing or malformed
keys fail locally; upstream HTTP failures surface structured service errors.

## Capabilities

- Mailboxes: list, inspect settings/table fields, create, update, and delete.
  Optional parser/model settings follow the provider's `preset`, `ml_model`,
  `has_raw_data`, `parse_sig`, and `receive_email` parameters.
- Documents: list/search one page, fetch extracted JSON, submit HTML/text
  asynchronously, synchronously parse HTML/text, reprocess, and skip in bulk.
  Existing `limit` maps to `per_page` (1–500), and the existing single `status`
  filter is serialized as a one-element query array. Dates use `YYYY-MM-DD`.
- Parsed data: retrieve a page of extracted records and collected email addresses.
- Templates: list a page, inspect, enable, disable, delete, and clone existing
  templates into another mailbox. Use list_templates on the target to discover
  cloned template IDs.
- Webhooks: list, inspect, create, and delete. Supported events are `doc.parsed`,
  `doc.parsed.flat`, `doc.fail`, `doc.received`, and `table.parsed`; the last requires
  a table ID from get_mailbox. Optional creation settings include name/enabled.

## Parsing behavior

`submit_document` remains asynchronous at `POST /mailboxes/<id>/doc`.
`parse_document_sync` uses `POST /mailboxes/<id>/doc-sync`. Both require non-empty
HTML or text; HTML takes precedence, and legacy subject input supplies the name
when a name is absent. These endpoints support template-based and GPT-powered
parsers. AI-powered parsers and OCR converters require file upload workflows.

The synchronous response provides doc_id, parsing_in_progress, status, metadata,
and extracted json. Nullable metadata is omitted from optional fields. When
parsing_in_progress is true, fetch the document later with get_document.

## Triggers

Enable the manual `mailbox_events` group on the intended Parsio API-key
connection. Generate a private 32-byte hexadecimal pairing token and enter it
both on that connection and in callback setup. It is not sent to Parsio.
In **Integrations → Webhooks**, create one Parsio webhook per mailbox and
document event, or per parsed table. Copy the Signing Secret displayed for each
webhook into callback setup along with its mailbox and event (and table ID
for `table.parsed`). Use a non-resolving placeholder URL or leave the provider
hook disabled until callback setup is saved; then set the real URL in Parsio
and enable delivery. Disable or delete the webhooks in Parsio when no longer
needed. The webhook management API does not document retrieval of the Signing Secret.

| Trigger | Parsio event |
|---|---|
| `document_received` | `doc.received` |
| `document_parsed` | `doc.parsed` |
| `document_parsed_flat` | `doc.parsed.flat` |
| `document_failed` | `doc.fail` |
| `table_parsed` | `table.parsed` |

Example: `{ "mailboxId": "mailbox_1", "documentId": "document_1", "status": "parsed", "data": { "doc_id": "document_1", "field1": "value1" } }`.
Table events include `tableId` and may omit `documentId` when only table data
is delivered. Nested and flat data are preserved. When the document ID is
available, byte-identical redeliveries deduplicate for 24 hours per configured
target. Table-only requests without a document ID are not deduplicated because
different documents can produce identical rows. Parsio does not document a
signed delivery timestamp. One callback setup accepts up to 25 webhooks with
distinct Signing Secrets; requests over 2 MiB cannot be delivered.

See the [webhook API](https://help.parsio.io/public-api/parsio-public-api#manage-webhooks)
and [signature protocol](https://help.parsio.io/data-export-integrations/send-data-to-webhook-1).

## Sources

- https://help.parsio.io/public-api/parsio-public-api
- https://help.parsio.io/public-api/parse-html-and-text-documents-using-api-1
- https://help.parsio.io/public-api/parse-pdf-and-files-using-api-1
- Public Postman collection linked from the API reference:
  https://help.parsio.io/file/90921d2e-8d34-431e-8072-d43f93114c0c

No account/self endpoint is documented. File upload, download/export, and
template creation are outside this package's tool coverage.
