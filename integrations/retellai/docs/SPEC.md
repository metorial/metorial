# Retell AI Integration

Authenticate with a Retell API key from the dashboard. Requests use `Authorization: Bearer <API_KEY>`. There is no OAuth flow, tenant configuration, or public current-user endpoint in the documented API.

## Supported workflows

- Voice agents: create, get, update, delete, publish a draft version, and search/list unique voice agents with cursor pagination.
- Retell LLM response engines: create, get, update, delete unused engines, and list with cursor pagination. Create an engine before assigning its ID to a prompt-based voice agent.
- Calls: create browser calls with gateway connection details, make outbound phone calls, list/filter call history with pagination and date ranges, inspect transcripts and post-call analysis, delete records, and download recording variants.
- Batch calls: initiate or schedule a campaign with per-task agent overrides and dynamic variables.
- Phone numbers: purchase, get, list with pagination, update routing and country restrictions, and delete. Agent routing uses weighted lists with optional versions or environment tags.
- Knowledge bases: create from text or public URLs, list, inspect asynchronous indexing status, and delete.
- Voices and capacity: browse/filter the voice library and inspect account concurrency.

Recording download URLs may expire. Downloads can renew them by retrieving the call again. The call-details tool retains its recording URL metadata for compatibility.

Creating a web call registers a room; a browser must join with the returned access token, transport, ICE servers, and expiration. Outbound calls and campaigns require owned/imported numbers and approved destinations. Purchasing numbers and actual connected calls may incur charges.

Multilingual agents require the explicit `languages` locale array; single-language agents use `language`. The legacy `multi` scalar is unsupported by the provider.

## Boundaries

Chat/SMS tools, custom telephony import, conversation-flow authoring, voice cloning, simulation testing, and knowledge-source mutation are outside this integration's current tool surface.

## Events

Enable the desired callbacks on a connection whose Retell key has [Monitor → History Read](https://docs.retellai.com/accounts/manage-api-keys). No Retell webhook settings need to change. Retell's agent webhook setting replaces any existing agent endpoint and suppresses account-level delivery. Its signatures use the workspace's designated API key, so these callbacks instead read authenticated history.

| Group | Callback keys |
| --- | --- |
| `call_history` | `call_started`, `call_ended`, `call_analyzed` |
| `chat_history` | `chat_started`, `chat_ended`, `chat_analyzed` |

Started callbacks report records with a provider start timestamp, excluding calls that never connected. They may first be observed after the session has already ended. Ended callbacks report terminal records with a provider end timestamp. Analyzed callbacks include `analysis` once it is present in history. Output includes `sessionId`, `agentId`, `status`, provider timestamps in Unix milliseconds when available, and optional `disconnectionReason`. Example: `{"sessionId":"call_123","agentId":"agent_123","status":"ended","endedAt":1797890400000}`. IDs are the dotted event type and session ID, such as `call.ended:call_123`.

The first poll establishes a baseline without replaying prior events. Each scan covers up to one hour of new history and overlaps the prior hour for delayed records and analysis. Busy windows can span multiple polls, reporting successfully read pages as they go and finishing both timestamp filters before moving the window forward. Failed polls do not advance progress. Missing timestamps, analysis arriving outside the overlap, and provider deletions or retention can prevent delivery. Very high volumes can cause duplicate reports after the 24-hour deduplication period. Live transcript updates and individual transfer legs are not emitted. The dashboard-only alerting webhooks use the same designated signing API key and do not have a public incident history API.

## Official references

- [API documentation index](https://docs.retellai.com/llms.txt)
- [Voice agent listing](https://docs.retellai.com/api-references/list-agents)
- [Call listing](https://docs.retellai.com/api-references/list-calls)
- [Chat listing](https://docs.retellai.com/api-references/list-chats)
- [Webhook delivery and signature requirements](https://docs.retellai.com/features/secure-webhook)
- [Dashboard alert rules](https://docs.retellai.com/features/alerting-overview)
- [Browser call creation](https://docs.retellai.com/api-references/create-web-call)
- [Retell LLM creation](https://docs.retellai.com/api-references/create-retell-llm)
- [Knowledge base creation](https://docs.retellai.com/api-references/create-knowledge-base)
- [Publishing](https://docs.retellai.com/api-references/publish-agent)
- [Phone number listing](https://docs.retellai.com/api-references/list-phone-numbers)
