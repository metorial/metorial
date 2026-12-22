# DocuSeal API coverage

Authentication uses `X-Auth-Token` and the configured US/EU cloud API origin. No identity is inferred from the key or resource authorship.

| Tools | Native routes |
| --- | --- |
| list/get/create/update/clone/merge/archive template | `GET /templates`, `GET/PUT/DELETE /templates/{id}`, `POST /templates/pdf`, `/templates/docx`, `/templates/html`, `/templates/{id}/clone`, `/templates/merge` |
| create submission / create submission from PDF | `POST /submissions`, `POST /submissions/pdf` |
| list/get/archive/update submission | `GET /submissions`, `GET/DELETE/PUT /submissions/{id}` |
| download submission documents / merged get-submission PDFs | `GET /submissions/{id}/documents` with native `merge` option |
| list/get/update submitter | `GET /submitters`, `GET/PUT /submitters/{id}` |

The [API reference](https://www.docuseal.com/docs/api) documents cloud authentication and routes. The official [template controller](https://github.com/docusealco/docuseal/blob/master/app/controllers/api/templates_controller.rb) additionally confirms external-ID updates and positional role updates; these legacy options remain supported. [Submission](https://github.com/docusealco/docuseal/blob/master/app/controllers/api/submissions_controller.rb) and [submitter](https://github.com/docusealco/docuseal/blob/master/app/controllers/api/submitters_controller.rb) controllers clarify soft archival and irreversible completed signing. The [document controller](https://github.com/docusealco/docuseal/blob/master/app/controllers/api/submission_documents_controller.rb) uses account-configured file expiry; metadata does not publish that timestamp.

Responses use native wrappers, nullable signer details and exact native IDs. Lists preserve `pagination.count`, `next` and `prev`; absence or malformed responses fail visibly. Writes retain deliberate notification/signing defaults, and exact readbacks guard minimal receipts and partial updates. A failed readback cannot roll back the original operation. Archival is soft and history remains.

Download URLs are accepted only from supported cloud document hosts and paths, without credentials or redirects. Available PDFs are read within a combined 64 MiB bound and provided as downloadable files. This limit is local transport behavior, not a claim about provider upload or plan limits. Preview generation can retain files. Permanent deletion, identity discovery and self-hosted configuration are not offered.

## Signing events

The `signing_events` group supports [DocuSeal webhooks](https://www.docuseal.com/docs/api#webhooks): `form.viewed`, `form.started`, `form.completed`, `form.declined`, `submission.created`, `submission.completed`, `submission.expired`, and `submission.archived`. Trigger keys replace dots with underscores.

Webhooks are a [Pro feature](https://www.docuseal.com/resources/get-started-with-pro). Configure the endpoint manually in **Console → Webhooks** for the same team, cloud region and mode as the API key. Enter the endpoint’s HMAC signing secret on the connection and when completing event setup. Only then save or test the receive URL in DocuSeal. To stop deliveries, delete the webhook in the Console. Requests must carry an [HMAC signature](https://www.docuseal.com/resources/use-webhooks#how-to-verify-webhooks-with-hmac-signatures) with a timestamp within five minutes. DocuSeal documents retries for failed requests within 48 hours, or up to six days for `form.completed`. The [sender](https://github.com/docusealco/docuseal/blob/a6a46fbf10d338b01cd6b4f9bed5fd44f3b04afa/lib/send_webhook_request.rb) signs each attempt afresh and retains the original event timestamp, so a late retry can still pass signature verification and keep the same event ID. A retry beyond the hosted receiver's 24-hour deduplication window can be emitted again.

For `form.completed`, output can include `resourceId: 1`, `submitterId: 1`, `submissionId: 12`, `templateId: 6`, `status: "completed"`, `template: { "id": 6, "name": "Invoice" }` and `occurredAt: "2023-09-24T13:48:36Z"`. Fields vary by event. Without a provider delivery ID, deduplication identifies an event by its type, resource ID and event timestamp.
