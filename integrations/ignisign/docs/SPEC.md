# Ignisign Integration

Use the IgniSign API to create and manage electronic signature requests, signer identities, documents, and corporate electronic seals.

## Authentication

Current API keys begin with `skv2_` and identify an application and environment. The integration derives that scope from the key and validates it against the application context. API calls use Bearer authentication. Legacy stored connections may fall back to their saved application ID and environment.

## Workflows

- Create a draft request, initialize document placeholders, upload file or JSON content, assign signers, and publish the request.
- Use `create_signature_request_in_one_call` to create and publish a request with signer email addresses and document files or public document URLs.
- Use `get_signature_requests_status` to check several requests together; `get_signature_request` returns full context.
- Use `download_document` to download an original file and `get_signature_proof` to download a signed proof. Signature image downloads are optional.
- Use `seal_document` with a document payload or one stored document ID and the document hash signed with the emitter private key. Returned proof files are downloadable.

File upload sends multipart form data. JSON document content is supplied inside the `jsonContent` field. Document titles map to the provider's `label` field.

## Signature Request Closed notifications

Enable `signature_request_closed` with an API key that has access to
[list signature requests](https://ignisign.io/docs/ignisign-api/get-signature-requests-by-app-id-and-app-env)
in the connected application and environment. The
[provider list model](https://github.com/ignisign/ignisign-public-models/blob/ec4ed509045f33e31353ce3f9488240a0a34d8eb/src/signatures/signature-requests.public.ts)
supplies the terminal status and close time. Polls run every 15 minutes, with a
one-minute publication delay. The first poll sets the start time without
backfill. Each poll reads up to 20 pages; large
histories resume at the next page with the same time window. The time
checkpoint advances only after the last page. New requests do not restart the
scan; a shrinking list or a changed page size does. Page-number pagination
offers no stable snapshot, so changes to the list during a scan can hide a
request. Requests
without a close time, removed before reading, or made visible after their page
was scanned can be missed.

The event is `signature_request.closed` for `COMPLETED`, `CANCELLED`, `EXPIRED`,
and `FAILED`. For example:

```json
{
  "signatureRequestId": "sr_example",
  "status": "COMPLETED",
  "closedAt": "2026-10-13T14:47:44.000Z"
}
```

The ID combines the request ID, terminal status, and close time. This is
status metadata, not proof that every document was signed. No webhook endpoint
is provisioned: the documented [webhook token check](https://ignisign.io/docs/ignisign-api/check-webhook-event-token)
requires authenticated IgniSign API access, and not all incoming body fields
are authenticated by a signature.

## Sources

- [API authentication](https://www.ignisign.io/docs/ignisign-api/ignisigns-api)
- [One-call signing](https://www.ignisign.io/docs/ignisign-api/create-signature-request-in-one-call)
- [Official Node SDK](https://github.com/ignisign/ignisign-node)
- [Official public models](https://github.com/ignisign/ignisign-public-models)
