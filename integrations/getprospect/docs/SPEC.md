# GetProspect API contract

## Authentication and routing

Connect with an API key from [account settings](https://app.getprospect.com/settings/api).
The current [API v2 authentication contract](https://getprospect.com/api-docs/authentication) uses `https://api.getprospect.com/v2` and an `x-api-key` header. The email tools and account tools use this contract. Blank keys and empty email lookup identifiers produce actionable validation errors. HTTP and v2 envelope failures are reported as service errors.

Legacy lead, company, sequence, step, tag, note, and domain tools retain `https://api.getprospect.com/public/v1`, the `apiKey` header, their existing payloads, tool keys, and output fields. The current public v2 documentation does not document those legacy management endpoints. Their continuing provider support has not been verified, and this refresh does not map legacy CRUD semantics onto search or save endpoints.

## Email tools

- `find_email`: [POST /v2/email/find](https://getprospect.com/api-docs/email-finder), with `data.domain`, `data.first_name`, and `data.last_name`. A 200 response with `success: false` and `NOT_FOUND` is a normal lookup miss. A nullable email is omitted from the optional email output; status and domain health remain available.
- `verify_email`: [POST /v2/email/verify](https://getprospect.com/api-docs/email-verifier), with `data.email`. Returns mailbox status, domain health, mail provider, and whether the email uses a free provider. A 200 envelope containing `VERIFICATION_ERROR` is a service failure with the provider's retry guidance. Syntactically invalid addresses are sent to the provider for its documented free `invalid` verdict.

Both tools retain their existing input names and field types. Their output health fields are additive. The optional `confidence` field on `find_email` remains for compatibility, but API v2 does not document a confidence score. Both clients allow 100 seconds for a request: the provider recommends at least 95 seconds for find and 80 seconds for verify. The client does not automatically retry credit-spending operations.

## Account tools

- `get_current_user`: [GET /v2/me](https://getprospect.com/api-docs/me), returning user ID, email, names, timezone, account creation time, workspace ID/name/role, authentication channel, and API key ID. No secret key is returned. This operation spends no credits.
- `get_credit_balances`: [GET /v2/credits](https://getprospect.com/api-docs/credits), returning available, allowance, additional, and permanent balances for email search, email verification, and phone search, plus the next reset time. This operation spends no credits.

## Practical coverage and limits

The [current API index](https://getprospect.com/api-docs) additionally documents structured people/company search, enrichment, saves, blocklists, and jobs. Those management operations are outside the tools listed above.

## Events

Enable the desired workspace event using a GetProspect API key. The connection checks the workspace via [Get Current User](https://getprospect.com/api-docs/me) and [creates a signed HTTPS subscription](https://getprospect.com/api-docs/webhooks-create). GetProspect allows 25 active webhooks and up to 10 deliveries per second per workspace. Webhooks cost no credits, have no historical replay, and can stop if the creating key or user is removed.

| Event | Output (in addition to `eventId` and `occurredAt`) |
| --- | --- |
| `person.saved` | `personId`, `person`, `listIds`, `savedAt` |
| `person.email_found` | `personId`, `person` |
| `company.saved` | `companyId`, `company`, `listIds`, `savedAt` |
| `job.finished` | `jobId`, `jobType`, `status`, `job`, `links` |

For example, `person.saved` includes `eventId: "evt_6702a1b2c3d4e5f607182931"` and `personId: "64f1a2b3c4d5e6f7a8b9c0d1"`. The event ID is stable across delivery retries. GetProspect requires acknowledgment within 10 seconds and can retry transient failures six times, with the last retry after 24 hours. Test events acknowledge the connection without producing a workspace event. Sequence events are not enabled because their event body fields are not documented in the event reference.

This refresh was verified locally by building the integration; no authenticated provider calls, live E2E suites, or tool-use evals were run.
