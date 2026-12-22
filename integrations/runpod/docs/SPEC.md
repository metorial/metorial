# Runpod Integration Specification

## Authentication

Connect with a Runpod API key from **Credentials > API Keys**. Requests use an
`Authorization: Bearer` header. Read-only or restricted keys may permit only
some tools; use a key with the resource permissions needed for the workflow.
There is no required workspace or account configuration.

## API contracts

Resource management uses `https://api.runpod.io/v2`. The former REST v1 API is
deprecated and scheduled to retire on November 15, 2026. Tool field names remain
compatible with existing calls; request payloads translate to the nested v2
container, compute, storage, worker, and scaling objects.

Serverless job operations use `https://api.runpod.ai/v2/{endpointId}`. Account
identity uses the documented GraphQL `myself` query at
`https://api.runpod.io/graphql`, because REST v2 has no current-user endpoint.

## Capabilities

- **Discovery:** `list_compute_types` returns GPU model IDs and Serverless GPU
  pool IDs, CPU flavor IDs, memory, and prices. `list_data_centers` returns
  location IDs, storage tiers, region, and compliance information.
- **Pods:** List, get, create, update, start, stop, restart, and terminate.
  Pod creation selects exactly one GPU model or CPU flavor. CPU Pods require a
  vCPU count and cannot use host-local persistent storage. Pod mount kind cannot
  change after creation. Network volumes and persistent mounts are mutually
  exclusive.
- **Queue-based Serverless endpoints:** Create from a Serverless template,
  list, get, update, and delete. List and get distinguish queue-based and
  load-balancing endpoints; job operations and queue health apply only to
  queue-based endpoints. Read optional worker details. CPU
  endpoints accept CPU flavor IDs; GPU endpoints accept GPU model IDs (translated to eligible pools and model exclusions) or explicit GPU pool IDs. Compute
  family cannot change after creation. Scaling uses queue delay or request
  count; minimum workers cannot exceed maximum workers.
  Model selection excludes other models currently listed in the selected
  pools; later provider additions to those pools can become eligible.
- **Jobs:** Submit asynchronously or synchronously, read status and incremental
  stream chunks, cancel, retry failed/timed-out jobs, and purge queued jobs.
  A streaming handler is required for incremental output. Sync submission waits
  up to 90 seconds and may return a still-running job ID. Results expire after
  one minute for sync jobs and thirty minutes for async jobs. Custom execution
  timeouts range from five seconds to seven days; job TTL ranges from ten
  seconds to seven days. Handler inputs and results are model-specific JSON.
- **Templates:** Create, list owned and public catalog templates, get, update,
  and delete. Templates resolve into deployment configuration when creating a
  Pod or endpoint; later template edits do not update existing deployments.
- **Network volumes:** Create, list, get, rename, increase storage, and delete.
  Volume capacity is 10–4096 GB and cannot be reduced. Volumes must share a data
  center with their compute resources.
- **Private registries:** Create, list, inspect, and delete saved credentials.
  Passwords and usernames are write-only and are never returned by the tools.
- **Account and billing:** Identify the connected user or team and read account
  balance/hourly spend. Retrieve Pod, Serverless, and network-volume billing by
  resource and time range. Billing amounts are in USD.

## Compatibility limitations

The current REST API has no Pod `reset` action, spot/interruptible Pod create
field, or template `readme` field. Existing input fields remain declared, but
unsupported calls return an actionable error. GPU billing filters and custom
billing grouping are likewise unsupported; billing groups by resource ID.

The API resolves endpoint templates at creation and does not retain the source
template ID. Endpoint reads therefore return `templateId: null`; creation
returns the requested source template ID. Existing include-template and
include-endpoint-bound-template options remain compatible because v2 returns
resolved configuration and all owned templates directly.

Paginated Pod, endpoint, and owned-template lists follow provider cursors.
Worker details come from the provider's complete active-worker snapshot.
Pod filters apply to the complete fetched account list because v2 no longer
provides the v1 filter query parameters. The public template catalog is a
provider-curated, capped list rather than a complete search of all templates.

## Triggers

| Group | Triggers | Setup |
| --- | --- | --- |
| `pods` | `pod_created`, `pod_status_changed` | Connect an API key with `pods:read`. Watches owned Pods, including cluster members. |
| `queued_pods` | `queued_pod_resolved` | Connect an API key with `pods:read`. Watches deploy-when-available requests. |
| `audit_logs` | `audit_action_recorded` | Connect an API key with `audit:read` on a plan that includes audit logs. |

Example Pod output: `{"podId":"7h9k2m4n6p","name":"pytorch-training","status":"RUNNING","previousStatus":"STARTING","createdAt":"2026-06-01T12:00:00Z","observedAt":"2026-06-01T12:15:00Z"}`. Pod creation IDs use the Pod ID and creation time; state-change IDs include the Pod ID, committed observation sequence, and status. The first complete scan establishes a baseline. Later scans compare observed state, so brief transitions between scans, or Pods created and removed between scans, are not captured. Disappearance is not a termination event.

Example queued Pod output: `{"queuedPodId":"clz1x9k4a0000qw3h8s7d2f1g","podId":"7h9k2m4n6p","name":"pytorch-training","status":"DEPLOYED","failureReason":null,"createdAt":"2026-06-01T12:00:00Z","resolvedAt":"2026-06-01T13:05:00Z"}`. The group reports `DEPLOYED`, `FAILED`, `EXPIRED`, and `CANCELLED`; the event ID uses the queued request ID and status. A cancellation has no resolution timestamp, so an older request is reported as cancelled only if it was previously observed queued.

Example audit output: `{"actorId":"user_id_abc_123","resourceType":"pod","resourceId":"abc123","action":"delete","timestamp":"2026-09-02T00:00:00Z"}`. The provider does not include an entry ID; identical records are deduplicated by their fields. Audit values and email addresses are not included. The trigger starts at activation and rechecks the previous 15 minutes for late arrivals. Busy audit windows can span multiple polls, reporting successfully read pages as they go and rechecking the newly covered time on the next scan. Coverage is limited by audit retention and the polling overlap. Very high volumes can cause duplicate reports after the 24-hour deduplication period.

All groups poll approximately every 15 minutes and require durable checkpoints. Failed polls do not advance state. Pod and queued Pod snapshots still require a complete scan in one poll.

## Official references

- [REST v2 overview](https://docs.runpod.io/api-reference-v2/overview)
- [REST v1 migration](https://docs.runpod.io/api-reference-v2/migrate-from-v1)
- [REST v2 OpenAPI](https://api.runpod.io/v2/openapi.json)
- [Serverless requests](https://docs.runpod.io/serverless/endpoints/send-requests)
- [Serverless operation reference](https://docs.runpod.io/serverless/endpoints/operation-reference)
- [Pod list and state](https://docs.runpod.io/api-reference-v2/pods/list-pods)
- [Queued Pod outcomes](https://docs.runpod.io/api-reference-v2/pods/list-queued-pods)
- [Audit logs](https://docs.runpod.io/api-reference-v2/audit-logs/list-audit-logs)
- [GraphQL schema](https://graphql-spec.runpod.io/)
