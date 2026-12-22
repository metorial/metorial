# Exa API contract

Authentication uses a printable API key in `x-api-key` at `https://api.exa.ai`. Websets use `/websets/v0`, including `GET /websets/v0/teams/me` for the connected team. Available product access, credits and rate limits depend on the key and plan.

| Tools | Native contract |
| --- | --- |
| `web_search`, `get_contents`, `find_similar`, `answer_question` | Search/content/similarity/answer endpoints; results preserve missing titles and IDs. Contents accepts URLs or temporary IDs and exposes native per-document status. These reads can consume credits. |
| `create_research`, `get_research_status` | Exa retired `/research/*`. Historical inputs and outputs remain registered. Calls return a local 410 retirement error with guidance for new searches and asynchronous research. |
| `create_webset`, `get_webset`, `list_websets`, `update_webset`, `delete_webset`, `cancel_webset` | Native Webset object and exact receipts. Creation uses an entity object; custom entities require description. Update is POST with title/metadata, not PATCH. Reads accept documented external IDs; dependent resources require native parent IDs. |
| `list_webset_items`, `get_webset_item`, `delete_webset_item` | Native parent/child IDs, `properties.url`, criterion evaluations and nullable enrichment arrays. Additive `enrichmentResults` preserves the native data; the historical map uses exact enrichment IDs. Native item listing supports sourceId, not the retained status filter. |
| `create_enrichment`, `update_enrichment`, `delete_enrichment` | Native description/format/options and exact parent receipts. Deletion cancels running work and removes existing results; it does not undo cost or history. |
| `create_monitor`, `delete_monitor` | Root `/websets/v0/monitors`; search behavior requires config/count. Five-field Unix cadence must run at most daily. The adapter accepts fixed minute/hour schedules; more complex cadence requires direct native validation. The historical refresh enum is retained but refused. Deletion reads exact parent ownership before DELETE. |
| `export_webset`, `get_export_status` | Historical `/websets/v0/websets/{id}/exports` compatibility routes, unverified in current public API/SDK. Validated legacy status metadata only; no current availability, downloadable file or renewal guarantee. |
| `get_team_info` | Native team ID/name, active/queued concurrency, nullable limits. |

List pages preserve native `hasMore` and `nextCursor`; missing or repeated continuation cursors are refused. No guessed total, page completion or absence proof is added. Responses are bounded locally to 16 MiB; private independent reads use a 4 MiB streaming bound. Inputs and responses screen known key reflections, including bounded encoded variants; this is not a universal secret guarantee or a guarantee that shared internal HTTP traces discard encoded data.

Search supports current modes including instant, deep-lite and deep-reasoning while preserving neural compatibility from the official SDK. Company/people searches reject unsupported publication-date and excludeDomains filters. Legacy crawl-date filters remain accepted but are deprecated and ignored by the provider. Top-level maxAgeHours maps into content freshness settings.

No standalone import or webhook management tools, account administration or new export APIs are exposed. Mutation receipts validate identity and parent but do not provide compare-and-swap, complete billing reconciliation, or reversal of external effects. The private suite therefore gates paid queries, retained jobs, mutations and legacy exports before effects unless separately approved complete lifecycle observers become available.

## Websets events

The `websets_events` group uses [team discovery](https://exa.ai/docs/websets/api/teams/get-team-info) and automatically [creates](https://exa.ai/docs/websets/api/webhooks/create-a-webhook), [reads](https://exa.ai/docs/websets/api/webhooks/get-a-webhook), and [deactivates](https://exa.ai/docs/websets/api/webhooks/delete-a-webhook) a team webhook. When a deletion returns not found, an authorized [active hook list](https://exa.ai/docs/websets/api/webhooks/list-webhooks) must confirm absence within ten pages. The existing API key must have access to Websets and webhook management. No additional authorization or dashboard setup is required.

Setup checks a complete active hook list (up to ten pages of 200) before creating anything and stops if the exact receive URL is already occupied. After an uncertain create, it only deactivates a uniquely listed hook whose exact URL and unique setup marker both match on readback. A hook from a previous attempt is not adopted or deleted: Exa returns the signing secret only on create. Exa does not document atomic create-if-absent or immediate list visibility for a timed-out request. If ownership or inventory cannot be confirmed, setup fails without deleting an ambiguous hook; review the team’s active hooks before retrying.

| Trigger key | Exa event types |
| --- | --- |
| `webset_events` | `webset.created`, `webset.deleted`, `webset.paused`, `webset.idle` |
| `webset_search_events` | `webset.search.created`, `webset.search.canceled`, `webset.search.completed`, `webset.search.updated` |
| `webset_item_events` | `webset.item.created`, `webset.item.enriched` |
| `webset_import_events` | `import.created`, `import.completed` |
| `webset_monitor_events` | `monitor.created`, `monitor.updated`, `monitor.deleted`, `monitor.run.created`, `monitor.run.completed` |
| `webset_export_events` | `webset.export.created`, `webset.export.completed` |

Output example: `{"eventId":"evt_123","eventType":"webset.idle","createdAt":"2023-11-07T05:31:56Z","resourceId":"ws_456","resourceType":"webset","resource":{"id":"ws_456","object":"webset","status":"idle"}}`. The native event ID is the stable output ID and suppresses repeat deliveries for 24 hours. Only `websets-event.v1` is accepted, with the per-webhook signature and a five-minute timestamp tolerance. Exa expects 2xx within 10 seconds, retries up to 20 attempts, and retains [events](https://exa.ai/docs/websets/api/events/types) for 60 days; triggers do not backfill them. These are [Websets deliveries](https://exa.ai/docs/websets/api/webhooks/websets-event), separate from search monitor deliveries. Live delivery has not been verified.

Official sources: [current OpenAPI](https://exa.ai/docs/exa-spec.json), [team context](https://exa.ai/docs/websets/api/teams/get-team-info), [Research API retirement](https://exa.ai/docs/reference/deprecations#research-api), [Webset creation](https://exa.ai/docs/websets/api/websets/create-a-webset), [enrichment creation](https://exa.ai/docs/websets/api/websets/enrichments/create-an-enrichment), [official JavaScript SDK](https://github.com/exa-labs/exa-js).
