# Bolna Integration Specification

Bolna provides conversational Voice AI agents with speech recognition, language models, and text-to-speech. Authenticate with an API key from Developers → API Keys in https://platform.bolna.ai. Requests use Bearer authentication at https://api.bolna.ai; no global configuration or OAuth is needed.

## Supported capabilities

- Agent create, read, list, partial update, and deletion through the current `/v2/agent` APIs.
- Outbound calls with scheduling, prompt variables, calling guardrail overrides, and retry configuration. Cancellation applies to queued or scheduled calls, or all queued calls for an agent.
- CSV batch creation, scheduling, reading, listing, stopping, and deletion. CSV files use a `contact_number` header and E.164 numbers. Batch schedules accept numeric UTC offsets, must be within 30 days, and dispatch immediately when less than ten minutes ahead.
- Execution details, raw logs, transcripts, costs, and optional downloadable recordings. Agent history defaults to the previous seven days. Explicit UTC date bounds must be paired and no more than seven days apart. Batch history uses the paginated v2 endpoint.
- Knowledge base creation from public URLs, reading, listing, and deletion. Agent creation accepts processed knowledge base IDs from `manage_knowledge_base` and resolves their vector IDs before binding them.
- Read-only account identity, wallet balance, and concurrency.
- Owned phone number discovery and available number search, plus inbound agent linking and unlinking.
- TTS provider/model discovery by language and paginated voice lists. Omit provider/model IDs to discover a page across supported models for English, or supply both IDs from `list_voice_providers`.

Agent creation supplies a complete English conversation pipeline when optional component settings are omitted: GPT-5.4-mini, the documented ElevenLabs Angelica voice, Deepgram Nova-3, and Plivo audio input/output. Use `telephonyProvider` to select another supported telephony provider and `synthesizer` to choose a voice from the current catalogue.

## Events

Enable the desired `call_executions` callbacks on an existing Bolna API-key connection. The integration discovers the accessible agents and polls execution history every 15 minutes. No agent webhook changes are required: [Bolna's outbound agent webhooks](https://www.bolna.ai/docs/concepts/security#webhook-and-tool-call-security) are unsigned and require source-IP verification.

- `execution_completed`: Bolna reports `completed`. `call-disconnected` is not final because processing can still be in progress.
- `execution_unsuccessful`: Bolna reports `no-answer`, `busy`, `failed`, `canceled`, `stopped`, `error`, or `balance-low`.

Output includes `executionId`, `agentId`, `status`, `createdAt`, and `updatedAt`, plus `agentVersionId`, `batchId`, and `terminationReason` when supplied. For example: `{"executionId":"e7c1a2b3-4d5e-4f60-8a1b-2c3d4e5f6a7b","agentId":"5bc97541-e320-4d95-a3a5-242cfe45621d","status":"completed","createdAt":"2026-12-21T19:00:00Z","updatedAt":"2026-12-21T19:01:00Z"}`. IDs combine the event type and execution ID, such as `execution.completed:e7c1a2b3-4d5e-4f60-8a1b-2c3d4e5f6a7b`; repeated unsuccessful statuses do not generate additional callbacks for the same execution.

The first poll establishes a baseline. Each successful scan advances the checkpoint by at most one hour and revisits executions created within two hours before the previous checkpoint. Updates without a timestamp, older scheduled executions, and executions or agents removed before a scan can be missed. Exceeding 200 agents or 300 history pages per scan, or a request failure, leaves the checkpoint unchanged for retry.

For accounts using Bolna Workflows (currently beta), enable `workflow_executions` to monitor contact runs using the same API key. Both batch campaigns and single-run API campaigns are discovered automatically. The integration does not replace the workflow's sole webhook destination or rely on its static custom headers as a signed delivery.

- `workflow_execution_completed`: the contact reached an end node. The separate `outcome` can be `success`, `failure`, or `neutral`.
- `workflow_execution_interrupted`: the workflow status became `failed`, `cancelled`, or `aborted` without reaching an end node.

Output example: `{"executionId":"exec:campaign:CUST-9931","campaignId":"3c90c3cc-0d44-4b50-8888-8dd25736052a","workflowId":"b6f1a2c4-1e2d-4a3b-9c5d-7f8e9a0b1c2d","workflowVersion":3,"status":"completed","outcome":"success","updatedAt":"2026-12-21T18:05:00Z"}`. `terminationReason` is included when available. IDs combine the event type and execution ID. After baselining, 15-minute polls overlap by an hour and advance by at most one hour per complete scan. The limits are 40 eligible campaigns and 60 pages per scan. Runs no longer visible in history cannot be recovered.

## Scope

Phone number purchase, voice cloning, provider credential management, enterprise sub-accounts, SIP trunk administration, extraction templates, and workflow authoring are not exposed. Agent creation exposes the common single-task conversation configuration; advanced graph or multi-task authoring remains in the provider dashboard/API.

## API references

- [Authentication](https://www.bolna.ai/docs/api-reference/authentication)
- [Agent APIs](https://www.bolna.ai/docs/api-reference/agent/v2/overview)
- [Calls](https://www.bolna.ai/docs/api-reference/calls/make)
- [Execution history](https://www.bolna.ai/docs/api-reference/executions/get_executions)
- [Execution statuses](https://www.bolna.ai/docs/api-reference/executions/get_execution)
- [Account identity](https://www.bolna.ai/docs/api-reference/user/info)
- [Workflow campaigns](https://www.bolna.ai/docs/api-reference/workflow-campaigns/list)
- [Workflow execution history](https://www.bolna.ai/docs/api-reference/workflow-campaigns/list-executions)
- [Workflow webhook behavior](https://www.bolna.ai/docs/workflows/execution-webhook)
- [Batch APIs](https://www.bolna.ai/docs/api-reference/batches/overview)
- [Knowledge bases](https://www.bolna.ai/docs/api-reference/knowledgebase/overview)
- [Voice providers](https://www.bolna.ai/docs/api-reference/voice/get_providers)
- [Voices](https://www.bolna.ai/docs/api-reference/voice/get_all)
