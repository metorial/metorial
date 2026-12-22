# PrintAutopilot Integration

PrintAutopilot connects applications to physical printers through remote PDF queues and a desktop print client. The base URL is `https://printautopilot.com/api`.

## Authentication

The connection uses a bearer **connection token** from the dashboard. The provider documents this token for print-app endpoints: `/printers`, `/print-jobs`, and `/finish-print-jobs`.

Document submission uses a separate **queue API token**, supplied as `printQueueToken` to `submit_document`. The queue token replaces the connection token in the Authorization header for that request.

## Tools

| Key | Provider request | Contract |
| --- | --- | --- |
| `submit_document` | `POST /document/create` | One JSON object containing `fileName` and `base64`. The tool validates base64 and a PDF header before submission. The documented accepted response is HTTP 202 with `status: "ok"`. |
| `list_print_jobs` | `GET /print-jobs` | Returns an array of groups with `Printer`, `PaperSize`, `scaling`, and `documents`. Document IDs and filenames remain in output; valid PDF contents are available as downloadable files. Invalid documents retain their metadata with `pdfError` so failed printing can be acknowledged. |
| `create_printers` | `POST /printers` | A JSON array of printer names and `paperSizes`; each paper size contains `name`, `height`, `width`, and `rawKind`. Dimensions keep the printer driver's original units, which the API reference does not define. |
| `finish_documents` | `POST /finish-print-jobs` | A JSON array of document `id`, `state` (`success` or `failed`), and optional `err_msg`. Record results after actual printing. |

The existing tool keys and input field types remain available. The document submission API does not support batching PDFs. The published reference does not document pagination, queue discovery, identity, or full print-history retrieval. The `check-version` route is explicitly restricted to the provider's own client and is not exposed.

## Events

**Document Observed in Print Queue** uses the desktop connection token and
checks the queue every 15 minutes. Its first successful snapshot, even if
empty, establishes a baseline without emitting events. A later, newly
observed document emits `document.queued`, for example with
`queueId: 2`, `documentId: 3`, `printerId: 5`, `fileName: "test-document.pdf"`,
and `paperSize: "A4"`. The event ID is `<queue ID>:<document ID>`; events do
not include the PDF.

The API shows at most five waiting documents per queue. When credits run
out, it returns an empty array without removing pending documents. An empty
response leaves the saved checkpoint unchanged after baseline, even if
credits are exhausted for more than seven days. When documents are visible
again, their IDs take priority in the 5,000-entry checkpoint; absent IDs
expire after seven days on a nonempty snapshot. A previously observed ID
can be reported again if it was expired or dropped to fit that limit.
Documents never seen while hidden can be reported when they become visible.
Documents that come and go between checks can be missed; leaving the queue
is not evidence that printing succeeded.

## Sources

- [PrintAutopilot API reference](https://printautopilot.com/docs/api)
- [Current OpenAPI specification](https://printautopilot.com/docs/openapi.yaml)
