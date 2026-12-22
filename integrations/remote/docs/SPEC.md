# Remote API contract

The public scope and connection requirements are described in [README](../README.md). This package exposes 17 tools and no event subscriptions.

## Transport and response contract

Production uses `https://gateway.remote.com/v1`; sandbox uses `https://gateway.remote-sandbox.com/v1`. Requests have bounded timeouts and do not follow redirects. Resource IDs are validated before interpolation. Structured errors retain status and sanitized provider messages, without transport objects or credentials. Returned JSON redacts reflected credentials in strings and object keys.

Current responses use `data` objects containing named records, lists, and pagination. Exact reads require the requested resource ID to match the returned record. An offboarding may also identify itself by `offboarding_id`. Documented top-level `data` arrays are accepted where used by catalogs and policies. Malformed responses fail explicitly rather than becoming empty successes.

## Supported routes

| Area | Routes |
| --- | --- |
| Identity and companies | `GET /identity/current`; client-credentials-only `GET /companies` |
| Country discovery | `GET /countries`, `GET /countries/{country}/{form}` |
| Employment | `GET/POST /employments`, `GET/PATCH /employments/{id}`, `POST /employments/{id}/invite` |
| Amendments | `GET /contract-amendments` |
| Payslips | `GET /payslips`, authenticated `GET /payslips/{id}/pdf` |
| Leave | `GET/POST /timeoff`, `GET /timeoff/{id}`, `POST /timeoff/{id}/{approve,decline,cancel}`, `GET /timeoff/types`, `GET /leave-policies/{summary,details}/{employmentId}` |
| Expenses | `GET/POST /expenses`, `GET/PATCH /expenses/{id}`, `GET /expenses/categories` |
| Incentives | `GET/POST /incentives`, `GET/PATCH/DELETE /incentives/{id}`, `GET/POST /incentives/recurring`, `DELETE /incentives/recurring/{id}` |
| Offboarding | `GET/POST /offboardings`, `GET /offboardings/{id}` |
| Timesheets | `GET /timesheets`, `GET /timesheets/{id}`, `POST /timesheets/{id}/approve` |
| Cost discovery/estimation | `GET /cost-calculator/countries`, `GET /cost-calculator/regions/{slug}/fields`, `POST /cost-calculator/estimation` |

OAuth uses `/auth/oauth2/authorize` and `/auth/oauth2/token` on the selected host. Company authorization and customer token methods preserve their existing keys. Required endpoint scopes replace the historical blanket `company:manage` request. Refresh keeps the previous refresh token when the provider omits a rotated token; invalid expiry is rejected before normalization.

## Mutation contract

Country form versions accompany employment creates and updates. Partial update forms hydrate from a fresh employment. Update plus invitation is two provider operations: invitation failure explicitly reports that an accepted update may already have occurred.

Monetary fields accept safe integer hundredths only. Time off requires a complete explicit day/hour schedule. Expense update changes review status only. Recurring incentive deletion returns `alreadyScheduledIncentives` and sets `fullyCancelled` from that receipt, without asserting erasure or payout reversal. Termination detail risk facts are caller-supplied. All mutation results are provider acceptance/state records, not guarantees of later completion.

## Workforce event callbacks

The `workforce_events` group uses a customer API token with `webhook:write`,
which also permits listing. It discovers the authenticated company and leaves
existing OAuth scope requests unchanged. Remote events
`employment.onboarding.completed` and `timeoff.requested` map to
`employment_onboarding_completed` and `time_off_requested`. Example output:

```json
{"companyId":"d2091b1e-b1a4-437a-91ea-2809ffbb6d59","employmentId":"2614f814-b08e-4c8e-8c4d-ddbcc4692d99","timeOffId":"0073fcb5-b669-4e4a-b963-2a47744e75a1"}
```

Each HTTPS delivery is signed with a fresh timestamp; the receiver accepts
timestamps within five minutes and checks the signed company ID. It uses
`event_id` when present; otherwise it coalesces repeated deliveries of the same
milestone using event type and employment or time-off ID. See Remote's
[subscription lifecycle](https://developer.remote.com/docs/subscribing-to-webhooks),
[event catalog](https://developer.remote.com/docs/available-webhooks),
[signature format](https://developer.remote.com/docs/verifying-webhooks), and
[delivery limits](https://developer.remote.com/docs/receiving-webhooks).

An existing exact URL is never replaced. If a create response omits the
signing key, the company callback list cannot recover it. Use
`GET /v1/companies/{company_id}/webhook-callbacks` to compare the exact
destination and both subscribed events. If you confirm a matching callback
belongs to the failed setup, remove that callback by ID and retry. A response
with the signing key and exact configuration can still be reconciled if only
its ID is missing.

## Verification boundary

Schema contracts and controlled private scenarios cover the public scope. Local checks use mocks; provider behavior and country/product prerequisites require a dedicated sandbox profile and explicit fixture gates. No live personnel, payroll, reimbursement, or offboarding operations are part of routine verification.
