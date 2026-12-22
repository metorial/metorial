# Productlane integration

Manage customer companies, contacts, feedback threads, public roadmap items,
upvotes, and changelogs. The integration also reads workspace branding and
workspace members.

## API and authentication

The tools use `https://productlane.com/api/v2` with a `pl_v2_` API key sent as a
Bearer token. Productlane removed API v1 and `pl_v1_` keys on 20 November 2026;
existing connections need a new key. The key determines the workspace, so
`workspaceId` is optional and, when given, must match it.

Keys can be limited by scope: `threads:read`/`write`, `messages:write`,
`contacts:read`/`write`, `companies:read`/`write`, `changelogs:read`/`write`,
`projects:read`, `issues:read`, and `admin` (workspace details and members).
Limits are 1000 reads and 60 writes per minute.

## Available workflows

- List, retrieve, create, update, and delete companies, contacts, and changelogs.
- List, retrieve, create, and update feedback threads, and send thread replies.
- List portal projects and issues, retrieve projects, and list upvotes.
- Record portal feedback as a thread with portal origin.
- Retrieve workspace details and list members.

## Limitations

- `create_upvote` and `delete_upvote` always fail: the API has no upvote writes.
  Upvotes are listed as threads with `upvote` origin.
- Lists use cursors. `skip` is rejected, and `count` is the size of the page.
- Companies no longer accept `segments`, `autoAdd`, `tierName`, `statusName`, or
  `statusColor`, and company retrieval no longer includes upvotes.
- `language` is not supported when listing projects or issues. Projects and
  issues have no upvote counts.
- Threads report done as `PROCESSED`; completed cannot be told apart when
  reading. `COMPLETED` and `SNOOZED` can only be set by updating a thread.
- `NEW` cannot be restored on a thread that already left the new inbox.
- The workspace no longer reports whether the changelog is public.

## Events

A manually configured webhook verifies the `Productlane-Signature` HMAC-SHA256 (`t=...,v1=...`, five-minute tolerance) and emits `thread_created` and `contact_created`. Other event types are acknowledged and ignored. Productlane makes three delivery attempts.

## References

- [API reference](https://productlane.com/docs/api)
- [Migrating from v1 to v2](https://productlane.com/docs/api/introduction/migrating-from-api-v1-to-v2)
- [Authentication](https://productlane.com/docs/api/introduction/authentication)
- [Pagination](https://productlane.com/docs/api/introduction/pagination)
- [Errors](https://productlane.com/docs/api/introduction/errors)
- [Webhooks](https://productlane.com/docs/api/introduction/webhooks)
