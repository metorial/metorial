# Scale AI Integration

The integration targets the Scale annotation API at `https://api.scale.com/v1`. It does not target the separate GenAI v2 API.

## Authentication

Use an API key as the Basic authentication username with an empty password. Scale provides separate test and live keys; resources created in one mode cannot be referenced in the other. Live annotation task requests incur charges. No additional connection configuration is required.

Official reference: [Authentication](https://api-reference.scale.com/docs/api-reference/authentication).

## Capabilities

| Area | Tools and behavior |
| --- | --- |
| Projects | `create_project`, `get_project`, `list_projects`, `update_project`; default parameters and instructions, optional Studio consensus configuration. Discover names with `list_projects`. |
| Tasks | `create_task`, `get_task`, `list_tasks`, `cancel_task`, `update_task`; annotation payloads, metadata replacement, tag operations, deduplication ID updates/removal. |
| Batches | `create_batch`, `get_batch`, `list_batches`, `finalize_batch`; batch status and task counts, optional priority before finalization. |
| Team | `manage_team` lists teammates, invites members, or updates member roles. Invite and role updates require nonempty email addresses and a role. |
| Files | `import_file` imports a source URL and returns a Scale-hosted `scaledata://` reference for task creation. |
| Evaluation | `create_evaluation_task` creates known-answer quality tasks for Scale Rapid projects only. |
| Callbacks | `resend_callback` retries delivery for a completed or errored task to its configured receiver. Creation tools also accept provider callback destinations. |

Task type-specific parameters belong in `taskParams`. Explicit fields such as `project`, `instruction`, and `expectedResponse` take precedence over values in that parameter object. `update_project` follows the same precedence for explicit instructions and `patch`.

Task lists accept project/batch/status/type filters, tags, deduplication identifiers, review status, date windows, and optional temporary source-file URLs. Supply the returned `nextToken` to continue. `createdAfter` and `createdBefore` are sent as Scale's `start_time` and `end_time` filters.

Batch lists accept project/status/date filters, detailed progress, `limit`, and `offset`; use `nextOffset` when `hasMore` is true. `get_batch` requires both batch detail and status requests to succeed.

`update_task` rejects calls without an update. Use either `setTags` or incremental `addTags`/`removeTags`. Use either `uniqueId` or `clearUniqueId`. Metadata replaces the existing object; supply all keys you intend to keep.

Only pending tasks can be canceled. Repeated cancellation is idempotent. Rapid and Studio batches require finalization; Scale documents finalization as a no-op for other project types. The public reference does not expose project, batch, or imported-file deletion, so creation of these objects requires planning for their retention.

The legacy `update_project.ontology` input remains in the schema for compatibility but is unavailable. Supplying it fails before any update is made. Publish taxonomy changes in the Scale dashboard as described by the [Taxonomy service reference](https://api-reference.scale.com/docs/api-reference/taxonomy-service). Parameter updates use the documented `setParams` operation. Set `patch: true` to retain unspecified parameters; supplied arrays and objects replace their prior values. Omitting `patch` replaces all parameters.

## Events

| Group | Trigger | Example output |
| --- | --- | --- |
| `task_outcomes` | `task_completed` | `{"taskId":"576c41bf13e36b0600b02b34","taskType":"categorization","project":null,"batch":null,"uniqueId":null,"completedAt":"2026-12-21T08:30:00Z","response":{"category":"red"}}` |

Use the connected live or test key. The task watch can cover the key's entire scope or one project from List Projects. It uses the [task completion-time filters](https://api-reference.scale.com/docs/api-reference/tasks) and deduplicates by task ID and completion time, so a recalled task can complete again. No past events are replayed on activation. A ten-minute overlap handles late indexing. A window with more than 1,000 completions is narrowed and continued by later polls; records no longer visible on the API cannot be recovered.

The watch runs every 15 minutes and requires a durable checkpoint. Live delivery has not been verified.

Task and batch creation still accept externally managed callback URLs. Scale's `scale-callback-auth` identifies the sender using a dashboard key, but the documented [callback payload](https://api-reference.scale.com/docs/api-reference/callbacks) does not identify the account or live/test environment for safe connection routing. The documented default URL is a team setting, not a per-connection subscription API. The polling group does not claim to observe callback-only errors, audit changes, or recalls as separate events.

## Official sources

- [Projects](https://api-reference.scale.com/docs/api-reference/projects)
- [Tasks](https://api-reference.scale.com/docs/api-reference/tasks)
- [Batches](https://api-reference.scale.com/docs/api-reference/batches)
- [Callbacks](https://api-reference.scale.com/docs/api-reference/callbacks)
- [Taxonomy service](https://api-reference.scale.com/docs/api-reference/taxonomy-service)
- [Official Python SDK](https://github.com/scaleapi/scaleapi-python-client), including team management, imports, and Rapid evaluation tasks.
