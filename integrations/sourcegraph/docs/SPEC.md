# Sourcegraph API coverage

The 14 retained keys cover search, file/directory reads, repository list/exact reads, batch-change list/exact reads/close, insight list/create/delete, monitor list/create/delete and current-user identity. Authentication uses native access-token or sudo headers, with a saved instance binding for new connections and an explicit legacy config fallback.

Search uses the V3 event stream; query text and native filters are preserved. GraphQL operations use variables and documented presentation/input/connection shapes, validate receipts, report error locations and reject partial success. GraphQL remains a provider-documented unstable debug surface; deployment schema, permissions and Enterprise feature availability are prerequisites.

Cursor paging, bounded nested reads, nullable insight totals and native false/empty values are handled explicitly. File reads expose text as requested and binary metadata without fabricating downloads or URL renewal. Writes may retain historical/notification/code-host effects, and an uncertain response does not imply rollback. No admin, AI, indexing, repository ownership, or versioned API migration capability is claimed.

## Batch change closure trigger

Enable `batch_change_closed` in `batch_changes`. It requires
[Batch Changes read access](https://sourcegraph.com/docs/batch-changes/permissions-in-batch-changes)
and a deployment exposing the [`batchChanges` connection](https://github.com/sourcegraph/artifacts/blob/main/gql/batches.graphql)
through the [GraphQL API](https://sourcegraph.com/docs/api/graphql).
[Outgoing webhooks](https://sourcegraph.com/docs/admin/webhooks/outgoing) are
instance-wide and administrator-configured. This trigger uses the connected
credential's read access and does not enable that feed.

The event type is `batch_change.closed`; the ID and deduplication key
combine the native batch change ID and its canonical UTC close time.
The output does not contain repositories, changesets, or source code.

```json
{
  "batchChangeId": "QmF0Y2hDaGFuZ2U6MTcz",
  "closedAt": "2026-07-14T08:30:00Z"
}
```

Polling runs every 15 minutes and requires durable callback state. The first
poll establishes the activation time without replaying older closures. The
checkpoint is bound to the instance and its effective authenticated user, so
rotating that user's token does not reset progress.

There is no close-time sort or filter. Each scan uses the native cursor to read every visible state and
selects closures in a fixed time window ending 15 minutes before the scan
begins. A poll reads at most 20 pages of 100 records; larger lists resume
on the next poll. The completed-window watermark advances only after the
last page, and a failed poll retries from its previously committed cursor.
Large lists can delay delivery across several polls. Visibility delays or
clock skew beyond the 15-minute buffer, or deletion or loss of access before
the record is read, can hide closures. No live delivery or instance
compatibility has been verified.
