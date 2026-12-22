# CraftMyPDF integration

CraftMyPDF generates PDFs and images from reusable templates and JSON data.

## Authentication and regions

An API key from the API Integration dashboard is sent in the `X-API-KEY` header. The supported regions are Singapore (`default`), US East (`us`), Frankfurt (`eu`), and Sydney (`au`). Existing region values remain supported.

## Supported workflows

- Generate PDFs and JPEG/PNG images, with downloadable results.
- Submit asynchronous PDF generation and receive the completion callback at a supplied webhook URL.
- Merge existing PDF URLs or generate a combined document from multiple templates.
- Add watermarks or positioned text and fill existing PDF form fields.
- Retrieve PDF page count and document metadata. Page dimensions and form-field details are returned only if the provider supplies them.
- List, retrieve, clone, update, and delete templates; list template versions.
- Create embedded editor sessions and deactivate them using the returned session token.
- Retrieve connected-account quota counters and transaction history, including asynchronous delivery status.

Generated CDN URLs expire after the requested lifetime, which defaults to five minutes. Synchronous generation and manipulation tools provide downloadable copies before those URLs expire. The API reference does not document a URL-renewal endpoint; downloading a generated copy does not submit a new generation request.

## Events

Enable the wanted events using the same API key and region. No callback URL is required: the event source reads `GET /v1/list-transactions` rather than trusting the unverified per-job callback. Only `PDFGEN` records are included; previews, unknown, and non-final statuses are ignored.

- `pdf_generated` (`pdf.generated`): the file was generated; `success`, `webhook_success`, and `webhook_failed` qualify.
- `pdf_webhook_delivery_failed` (`pdf.webhook_delivery_failed`): the file was generated but callback delivery failed (`webhook_failed`).
- `pdf_transaction_error` (`pdf.transaction_error`): an `error` was recorded. This status does not establish whether a file was generated.

Event IDs combine event type and transaction reference. A record with `webhook_failed` can emit both applicable event types. Example output: `{ "transactionRef": "f1d3a8dc-c7ce-4ea4-b3f4-db9e71ea620b", "createdAt": "2021-08-28T03:10:36.855Z", "status": "success", "fileSizeBytes": 48213 }`.

Polling runs every 15 minutes, scanning up to five 100-record pages and considering records created within the last hour, including on the first run. Offset pages can shift as new records are logged. Older records, jobs whose status settles after the lookback, and records outside the scan budget may be missed. Transaction history does not provide a download URL.

## References

- [API reference](https://craftmypdf.com/docs/)
- [REST API guide](https://support.craftmypdf.com/rest-api-integration)
- [Secure access to generated PDFs](https://support.craftmypdf.com/secure-pdf-generation)
- [Asynchronous delivery and monitoring](https://support.craftmypdf.com/async-pdf-generation-retries-failures-monitoring)
- [Official transaction schema](https://craftmypdf.s3.ap-southeast-1.amazonaws.com/craftmypdf_api/craftmypdf_api.yaml)
