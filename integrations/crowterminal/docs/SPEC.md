# CrowTerminal API Specification

The [CrowTerminal agent API](https://www.crowterminal.com/llms.txt) documents
memory, ingestion, validation, posting, and webhook notifications. Existing
posting and scheduling tools use a distinct `/v1` API surface; the agent
webhook reference does not establish compatibility of those routes or that
actions on `/v1` generate agent posting notifications.

## Authentication

In the API Token field, enter a bearer key issued for the agent from
the [Agent Keys dashboard](https://app.crowterminal.com/agent-keys). The
event source uses the hosted `https://api.crowterminal.com` origin, not a
custom posting API base URL.

## Events

Enable any of the following triggers. Registration is automatic through
`POST /api/agent/webhooks` for the connected agent credential; hook discovery
and removal use the same [documented webhook API](https://www.crowterminal.com/llms.txt).
After creation, the webhook list must confirm the callback URL, the full
event set, and that delivery is active. The response may use either the flat
ID shown in the reference or the nested ID used by the
[published SDK](https://unpkg.com/crowterminal@0.1.1/dist/index.mjs).
The provider documents a general agent API limit of 1,000 requests per hour
per key.

| Trigger | Event type |
| --- | --- |
| `skill_updated` | `skill.updated` |
| `skill_version_created` | `skill.version_created` |
| `data_ingested` | `data.ingested` |
| `validation_blocked` | `validation.blocked` |
| `posting_completed` | `posting.completed` |
| `posting_failed` | `posting.failed` |

Events contain `event`, `agentId`, `timestamp`, and the provider's
event-specific `data` object. For example, a skill update can contain
`event: "skill.updated"`, `agentId: "agent_xxx"`, and
`timestamp: "2026-02-18T12:00:00Z"`. Only correctly signed deliveries for the
registered webhook are accepted. CrowTerminal does not document a separate
delivery ID, retry schedule, or replay window. The event ID is a digest of
the signed request body: identical deliveries deduplicate for up to 24 hours;
no deduplication is promised for nonidentical redeliveries.
