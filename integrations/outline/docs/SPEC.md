# Outline API scope

The integration covers documents, collections, collection memberships, users, comments and groups through the [official RPC API](https://www.getoutline.com/developers) and [official OpenAPI specification](https://github.com/outline/openapi).

API tokens authenticate with Bearer authorization against the configured HTTPS instance. The instance setting belongs to authentication because profile discovery uses `auth.info`. A legacy stored instance setting is retained as a validated fallback for existing tool connections. No user or workspace identity is inferred from a token.

All fifteen tools preserve the original thirteen public keys. Added tools are `get_current_user` and `export_document`. Existing management tools provide exact native collection/comment/group/membership reads. Document update supports native revision and edit-mode guards; existing append/done fields are preserved according to the current server schema. Lifecycle receipts distinguish trash, archive, restore, move and irreversible permanent deletion. Move receipts may identify several affected documents and collections.

Responses retain native nulls and current identifiers. Legacy template flags are returned only when supplied by the server. Pagination is explicit; no automatic page following or mutation retry occurs. Invalid action/field combinations fail before requests. Current unsupported template creation fails with remediation rather than silently creating an ordinary document.

Exports use the native POST Markdown response. They exclude descendant exports, asynchronous jobs and bundled files. Content is limited to 8 MiB, and embedded link expiration is not treated as export-file expiration. No expiry time or renewal endpoint is invented.

Stars, pins, import, upload, shares, polling and broader user administration are outside this bounded implementation.

## Workspace events

The `workspace` automatic webhook group requires an active workspace administrator API token with `auth.info` and `webhookSubscriptions.list`, `.create` and `.delete`. The [management API](https://www.getoutline.com/developers) and [delivery guide](https://docs.getoutline.com/s/guide/doc/webhooks-gB7HYhS6yq) describe HTTPS setup and signed events.

| Trigger | Events |
|---|---|
| `document_events` | `documents.publish`, `documents.update`, `documents.archive`, `documents.delete` |
| `collection_events` | `collections.create`, `collections.update`, `collections.delete` |
| `comment_events` | `comments.create`, `comments.update`, `comments.delete` |

Outline currently caps subscriptions at ten per workspace and expects a successful response within five seconds. Repeated failures can disable the subscription; exact retry and disable behavior may vary by server version. The provider can omit private or draft content from delivery. Delivery IDs identify delivery attempts, not the underlying object mutation. Repeated deliveries with the same ID deduplicate within 24 hours; regenerated delivery IDs are distinct.

If a create response is lost, registration looks for that attempt's exact name and URL in the workspace list. If it cannot verify the requested configuration, it reports the original create error. Before a retry creates anything, it checks the authorized workspace list for the exact URL and generated ownership marker. If one enabled hook matches the requested events and has a valid signing secret, it is reused. Current Outline only exposes listed secrets to tokens with access to [`webhookSubscriptions.update`](https://github.com/outline/outline/blob/main/plugins/webhooks/server/api/webhookSubscriptions.ts). If the secret is hidden or the match is ambiguous or invalid, registration stops without creating or deleting hooks. Check **Settings → Webhooks** and the token's permissions before retrying.

This is a read-before-create check, not an idempotent provider operation. A late commit that is still absent from the retry's list, or becomes visible between the list and the new create, can still leave duplicates. Recovery depends on the Outline instance returning a complete list with the original name and URL; renamed or not-yet-visible hooks cannot be recognized.

Example `documents.publish` output: `{"deliveryId":"7b144670-576d-4268-9d74-05e9a23c94b0","workspaceId":"e58dff89-6cb2-4c33-9ef7-69ee2be15a60","actorId":"9002ac71-e98e-4070-ba69-cb2518bcb112","resourceId":"95c8c69a-2dbc-400e-8e7c-728209ea76d9","deliveredAt":"2026-12-21T12:00:00Z","model":{"title":"Release notes"}}`

Request and complete native response content are checked for reflected authentication values, including supported encoded forms, before transport or successful output respectively. A refused response may follow a write that already took effect; inspect the exact resource before retrying.
