# BambooHR API coverage

The 39-tool integration uses the company-owned HTTPS origin and documented API v1 routes, plus v1.1 for preserving optional goal fields during updates. Requests do not follow redirects. API keys use Basic authentication with an arbitrary password; OAuth authorization, token exchange and refresh use the company origin. Refresh requires the connection's saved redirect URI.

The 36 prior tool keys and input/output requiredness are retained. New capabilities are minimal caller identity, bounded resource discovery (employee cursor pages, current report pages and enabled ATS statuses), and exact employee/company file download. Administrative HR, payroll and photo management are outside the public scope.

## Employee events

The `employees` group automatically creates a permissioned webhook for the
connected company's API-key user. The user must have company metadata and
webhook access and remain active. Only the owner can remove the webhook;
clean up before deactivating that user. The existing OAuth grants do not
include webhook scopes. No monitor fields are configured, so update events
are not included.

The [company-information endpoint](https://documentation.bamboohr.com/reference/get-company-information)
verifies the connected subdomain. The integration confirms the new webhook's
ID, callback URL, JSON format and event set through [Get Webhook](https://documentation.bamboohr.com/reference/get-webhook)
before saving that ID and URL, the verified subdomain, and the per-webhook
signing key returned by [Create Webhook](https://documentation.bamboohr.com/reference/create-webhook).
Cleanup checks the connected subdomain and the saved ID and URL before deletion.

Deliveries authenticate against the key saved for that webhook. The numeric
`data.companyId` is part of the signed body, but the company-information
endpoint does not return a numeric ID to compare it with. The delivery
protocol does not document a signed webhook ID. The optional
`includeCompanyDomain` setting is left off: it adds a header whose name
isn't documented and which isn't covered by the signature.

`employee_created` and `employee_deleted` emit `employee.created` and
`employee.deleted`. Example:
`{"companyId":"12345","employeeId":"67890","timestamp":"2026-01-31T18:42:00+0000"}`.
The event ID combines company, event type, employee and provider timestamp;
the payload does not include a separate delivery ID. BambooHR retries
network and `5xx` failures up to five times, with the final delay at 40
minutes after the previous attempt. See [event-based webhooks](https://documentation.bamboohr.com/docs/event-based-webhooks),
[verification and retries](https://documentation.bamboohr.com/docs/webhooks),
and [permissioned webhook setup](https://documentation.bamboohr.com/docs/permissioned-webhooks).

## Provider behavior

- Caller employee ID `0` can be unbound. Employee field visibility and directory sharing are permission-sensitive.
- Current `/custom-reports` IDs and deprecated `/reports` IDs are different namespaces. Current reads are JSON pages; legacy JSON/CSV/PDF/XML export support is retained. Deprecated ad-hoc reporting uses current historical field values, without excluding inactive employees.
- Time-off status updates acknowledge a workflow transition. They do not prove final approval. Whos-out includes holidays; balances are permission-sensitive.
- The documented timesheet endpoint returns hour and clock entries together. Nullable start times distinguish hour entries from clock entries; no undocumented clock-list endpoint is used.
- Goal listing is capped at 50. Creation needs title/dueDate/owner sharing. v1.1 updates preserve omitted optional fields and milestone state.
- Training collections can be keyed objects. The provider uses the `type` query/body key and decimal-string cost amounts.
- Benefits are read-only company summaries and coverage levels, with exact employee-dependent filtering.
- Uploads use multipart file content and category permission checks. Creation receipts require a same-company, exact-scope Location. File deletion requires visible deletion permission and an absence readback.
- ATS status IDs must be visible and enabled. Application paging uses `page` and the provider completion flag; `pageLimit` has no documented contract.
- Transport failures discard upstream response bodies, credentials and raw error parents. Structured responses and decoded export text reject credential echoes.
- Table-row creation/update use the documented v1.1 endpoints. A 200 update can skip fields because of permissions; exact readback produces verified/unverified field lists. Creation does not fabricate a row ID. Deletion requires a positive receipt and subsequent absence.

## Official sources

- [Getting started and authentication](https://documentation.bamboohr.com/docs/getting-started)
- [Current public OpenAPI](https://openapi.bamboohr.io/main/latest/docs/openapi/public-openapi.yaml)
- [Employee reads](https://documentation.bamboohr.com/reference/get-employee)
- [Employee discovery](https://documentation.bamboohr.com/reference/list-employees)
- [Current saved reports](https://documentation.bamboohr.com/reference/list-reports)
- [Legacy saved reports](https://documentation.bamboohr.com/reference/get-company-report)
- [Ad-hoc reports](https://documentation.bamboohr.com/reference/request-custom-report)
