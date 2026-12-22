# Gusto capability scope

20 public tools preserve the existing 19 keys and add `get_current_context`. Production and demo OAuth use documented company-scoped grants, API version 2026-06-15, rotating refresh tokens and token introspection.

App integrations support the documented company/personnel/payroll reads and supported writes. Embedded-only legacy routes remain available to appropriately approved credentials; no company onboarding, migration, system-token creation, bank-account or tax-administration tools are added. Payroll operations report asynchronous acceptance. Form operations return metadata, not PDF content.

See the package README for compatibility limits and current official references.

## Payroll events

Enable `payroll_processed` (`payroll.processed`) in the `payroll` group on
a production or demo company connection with `payrolls:read`. Gusto's
[webhook subscriptions](https://docs.gusto.com/app-integrations/reference/post-v1-webhook-subscription)
and [Events API](https://docs.gusto.com/app-integrations/reference/get-events)
require a system token, so this trigger uses the company
[regular payroll list](https://docs.gusto.com/app-integrations/reference/get-v1-companies-company_id-payrolls).
The first successful poll baselines existing records; later polls report the
first observation of a processed regular payroll by company UUID and payroll
UUID. For example:
`{"companyId":"6bf7807c-a5a0-4f4d-b2e7-3fbb4b2299fb","payrollId":"b50e611d-8f3d-4f24-b001-46675f7b5777","checkDate":"2021-02-22","processedDate":"2021-02-18","payPeriod":{"startDate":"2021-02-01","endDate":"2021-02-15"}}`.

The check runs about every 15 minutes and reads regular processed payrolls with
check dates from 90 days ago to 14 days ahead. Off-cycle and external payrolls,
payment settlement and reversals are not included. Payrolls that never appear
within this window, including those that age out during an outage, can be
missed. A failed, inconsistent or over-limit scan does not advance the
checkpoint (maximum ten pages of 100 and 10,000 remembered IDs).
Delivery requires a callback runtime that persists polling state.
