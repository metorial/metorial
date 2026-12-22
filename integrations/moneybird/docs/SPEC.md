# Moneybird specification

The current supported tool and authentication specification is maintained in
[Moneybird capabilities](../SPEC.md). It describes the 21 public tools, observed
retirement outcomes, financial-history limits and PDF/UBL downloads.

Official API reference: https://developer.moneybird.com/.

## Sales invoice change events

The `sales_invoice_changes` group exposes `sales_invoice_changed`. Select an authorized administration and connect with `sales_invoices` access. Polling reads the [sales invoice synchronization endpoint](https://developer.moneybird.com/api/sales-invoices) every 15 minutes with the `updated_after` filter. Native [webhook creation](https://developer.moneybird.com/api/webhooks) requires all scopes, including `documents`, and expects HTTP 200 from the callback during creation.

An example output is `{"administrationId":"123","invoiceId":"506851420670003176","version":"1797591203"}`. Use the invoice ID with Get Sales Invoice for the current details. The administration, invoice ID and version identify the observation.

The initial scan is a silent baseline. The synchronization response is not paginated and documents no upper time filter. Each subsequent scan validates the full ID/version snapshot and delivers at most 500 changed versions per poll in stable invoice ID order. While that snapshot is being delivered, the poller continues from the saved batch without fetching a changing list. After the last batch, the next request overlaps by two hours before the captured snapshot's start, so time spent draining the backlog does not skip newer writes. A response containing more than 8,000 invoice versions exceeds the saved-snapshot limit and fails without advancing.

This is not a deletion feed and can miss intermediate versions and writes visible only after the overlap. Durable polling state is required.
