# Botpress integration

Use a Personal Access Token from Botpress Profile Settings. The connection identifies the account through `GET /v1/admin/account/me`; bot and integration access keys do not have the account/admin permissions required by this authentication method.

Discover authorized workspaces with `list_workspaces`, then bots with `list_bots`. Pass the chosen workspace or bot ID to subsequent tools. Previously stored default IDs remain a compatibility fallback; new connections need no opaque setup IDs.

The integration provides:

- Account identity and workspace discovery.
- Bot create/get/update/delete, including tags, state/event definitions, and installed integration configuration.
- Conversation create/get/get-or-create/list/update/delete and participant list/add/remove.
- Message send/list/get/delete and runtime user create/get/update/delete/list.
- Table create/get/update/delete/list and row create/get/find/update/delete/upsert, with documented pagination and batch limits.
- File metadata, UTF-8 text upload, list/get/delete, indexed search, and downloadable files.
- Custom event submission, declared persistent state get/set/patch, bot analytics, logs, and issues.
- Integration discovery and retrieval by ID or name/version.

Runtime requests act as the bot by default. For integration-specific operations, provide the installed integration ID or instance alias. Channels and tag keys must be declared by that integration. Creating a conversation does not install its channel; install and configure the integration on the bot first.

Bot analytics default to the last seven days. Logs default to the last 24 hours; keep the returned start/end times when following the pagination token. Log sorting applies within each returned page. State names must be declared in the bot definition. The retained legacy `task` state value is rejected because the current Runtime API has no task state.

File upsert accepts either a byte size for a subsequent PUT upload, or UTF-8 content whose size is calculated automatically. `get` with `download: true` prepares the uploaded file for download. Existing URL output fields remain available for compatibility; temporary URLs should be used promptly. Row batches return accepted rows and any per-row errors; inspect errors before retrying. Upserts include inserted and updated rows separately as well as their combined rows. Filter-based row deletion may start an asynchronous provider job, whose ID and status are returned. Use explicit row IDs for immediate targeted deletion.

Bot source-code deployment, arbitrary action execution, account billing/member administration, and platform event subscriptions are outside this integration's tool surface.

Official API contracts: [Admin](https://botpress.com/docs/api-reference/admin-api/getting-started/), [Runtime](https://botpress.com/docs/api-reference/runtime-api/getting-started/), [Tables](https://botpress.com/docs/api-reference/tables-api/getting-started/), [Files](https://botpress.com/docs/api-reference/files-api/getting-started/), and [Authentication](https://botpress.com/docs/api-reference/authentication/).

## Bot activity events

Select one bot discovered with `list_bots`. The connected personal access token
must have access to the bot's Runtime API. `conversation_created` and
`message_created` check the Runtime API's
[conversations](https://botpress.com/docs/api-reference/runtime-api/openapi/listConversations/)
and [messages](https://botpress.com/docs/api-reference/runtime-api/openapi/listMessages/)
across the bot's integrations. No Chat integration webhook is changed or
required; the separate [Chat API webhook](https://botpress.com/docs/api-reference/chat-api/introduction/)
is scoped to the Chat integration.

The first poll establishes a baseline without replaying old activity. Later
checks run every 15 minutes using a saved checkpoint, one-minute settling delay,
and up to two minutes of overlap for late data. Deleted activity and late writes
beyond the overlap can be missed. Windows cover at most one hour, 20 pages per
endpoint, and 2,000 events. Reaching a page or event limit shortens the
window before the checkpoint advances. Dense history can shorten the overlap.
A window still over the limit at minimum duration fails.

Event IDs combine bot ID, event type and provider resource ID. A message output
includes the provider message ID, bot ID, conversation ID, creation time,
direction, type and payload. For example:
`{"id":"message-1","botId":"bot-1","conversationId":"conversation-1","createdAt":"2025-01-15T12:00:00Z","direction":"incoming","type":"text","payload":{"text":"Hello"}}`.
