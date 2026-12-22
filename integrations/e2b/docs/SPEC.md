# E2B Integration

## Authentication

Provide a project API key from the E2B dashboard. Requests use the `X-API-Key` header against `https://api.e2b.app`; no project ID is required in connection configuration. The API key endpoints do not expose a current-user/profile endpoint. Team discovery and API-key administration require a separate bearer credential and are outside this integration's authentication method.

## Supported tools

| Capability | Tools |
| --- | --- |
| Sandbox lifecycle | `create_sandbox`, `list_sandboxes`, `get_sandbox`, `kill_sandbox`, `pause_sandbox`, `resume_sandbox`, `set_sandbox_timeout` |
| Reusable snapshots | `create_snapshot`, `list_snapshots` |
| Template discovery and deletion | `list_templates`, `delete_template` |
| Lifecycle history | `get_lifecycle_events` |
| Webhook management | `list_webhooks`, `get_webhook`, `create_webhook`, `update_webhook`, `delete_webhook` |
| Persistent volumes | `list_volumes`, `create_volume`, `delete_volume` |

Sandbox creation defaults to the `base` template. Pass environment variables, metadata, an optional timeout, auto-pause, and optional volume mounts by volume name and absolute sandbox path. Creation and resume read sandbox details so their outputs include actual timestamps and resource allocation. Sandbox and template lists use the current v2 endpoints and expose `nextToken` from the provider's `X-Next-Token` response header. Metadata filters use the provider's encoded query-string format. Page limits are 1–100.

Snapshots return `snapshotId` and `names`, including template tags. Supply `snapshotId` as `create_sandbox.templateId` to start another sandbox from the snapshot. The source sandbox ID is returned for creation and for a source-sandbox-filtered list. The API does not return snapshot creation timestamps or a separate template ID; legacy `createdAt` and `templateId` output fields remain empty for compatibility. Filter snapshot lists by `sandboxId` or `name`. The unsupported legacy source `templateId` filter returns a clear validation error.

For user-managed webhooks, use a receiver you control and supply a signing secret to verify requests. If omitted, a secret is securely generated but is not returned. Webhook updates require at least one changed field.

Direct code execution, shell commands, filesystem transfer, desktop control, and template building are separate SDK workflows and are not exposed by this integration.

## Triggers

The `sandbox_lifecycle` group automatically creates a signed webhook scoped to the project of the connection's API key. No separate project ID or webhook setup is required. Removing the last trigger using the registration removes its webhook.

| Trigger | E2B event |
| --- | --- |
| `sandbox_created` | `sandbox.lifecycle.created` |
| `sandbox_updated` | `sandbox.lifecycle.updated` |
| `sandbox_killed` | `sandbox.lifecycle.killed` |
| `sandbox_paused` | `sandbox.lifecycle.paused` |
| `sandbox_resumed` | `sandbox.lifecycle.resumed` |
| `sandbox_checkpointed` | `sandbox.lifecycle.checkpointed` |

Example termination output: `{"sandboxId":"sandbox-id","executionId":"execution-id","templateId":"template-id","buildId":"build-id","projectId":"project-id","timestamp":"2025-08-06T20:59:24Z","eventData":{"kill_reason":"request"}}`. Other events preserve their own event details under `eventData`. E2B attempts delivery up to three times. Retries reuse the event ID but not the delivery-attempt ID; the event ID is used for callback identity and 24-hour deduplication. The group does not backfill older events.

## Official references

- [API specification](https://github.com/e2b-dev/infra/blob/main/spec/openapi.yml)
- [Sandbox SDK](https://e2b.dev/docs/sdk-reference/js-sdk/v2.6.2/sandbox)
- [Lifecycle webhooks](https://e2b.dev/docs/sandbox/lifecycle-events-webhooks)
- [Lifecycle events API](https://docs.e2b.dev/sandbox/lifecycle-events-api)
- [Project API keys](https://docs.e2b.dev/projects)
