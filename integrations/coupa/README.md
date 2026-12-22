# Coupa

Query purchase orders, invoices, suppliers, requisitions, expense reports, contracts, approvals, users, accounts and receipts. Read exact records, create supported drafts and reference records, update supported fields, and approve or reject pending approvals.

Connect to the HTTPS root URL of your Coupa instance using OAuth Client Credentials and explicitly configured scopes. Existing deprecated API Key connections remain available where the instance supports them. Tenant permissions, configuration and feature availability determine which operations are accepted. Older connections without a recorded authentication mode must reconnect before tool use. Tokens accept documented long JWTs within an explicit local 1 MiB safety bound; client identifiers and client secrets use a local 4096-byte bound.

Results preserve native identifiers, exact decimal strings and unknown noncredential metadata. Documented supplier credential values are omitted. Search counts describe only the returned page; a full page reports possible continuation without claiming a complete inventory. Financial and administrative mutations can retain history, send notifications or affect downstream systems. Requested native writable fields must match the receipt before success is reported. Equivalent decimal formatting is accepted without rounding. Explicit empty strings are sent to Coupa for native validation. Failed verification does not imply rollback; safe requested and returned IDs remain available for reconciliation before retrying.

See [supported contracts and compatibility](docs/SPEC.md).

## Purchase order and invoice changes

Enable `purchase_order_changed` or `invoice_changed` on an existing Coupa connection with read permission for the corresponding resource. The triggers check the [Core API](docs/SPEC.md#document-changes) every 15 minutes. They return the instance, document type, ID, number when present, status and update time. For example, purchase order `42` updated at `2026-12-21T18:05:00Z` has event ID `42:2026-12-21T18:05:00.000Z`.

The triggers need saved polling progress, do not backfill changes before activation, and observe only current records: intermediate edits and deletions are not reported. Live delivery has not been verified.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
