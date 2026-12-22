# Botsonic Integration Specification

## Authentication and resource selection

Account API Secret Keys are sent as `USER-API-KEY` to bot-management endpoints under `https://api.botsonic.ai/v1/business`. Bot-scoped endpoints use a bot API token in `X-BOT-KEY`.

For an account connection, use `list_bots` to discover a bot, then pass its `botId` to a bot-scoped tool. The integration retrieves the bot token using the documented bot API key endpoint; an optional `workspaceId` selects the workspace. A Bot API Token connection directly targets the token's bot and cannot run account-wide bot management.

Existing stored connections without a credential-type marker retain their token: account management uses it as an account key, while bot-scoped calls without a bot ID use it as a legacy bot token. Supply a bot ID to resolve a token from an account key, or reconnect using the appropriate authentication method.

## Supported workflows

- Discover, create, inspect, and delete bots. Bot creation maps the public `name` field to the provider's `bot_name` field.
- Generate synchronous responses with optional conversation history, response format, source content, and starter-question context.
- Upload file URLs, text, or batches of URLs; inspect training-data processing and delete entries. Upload acceptance does not imply processing completion.
- Create, list, update, and delete starter questions; retrieve the welcome message and starter presets.
- Create, list, and delete FAQs; inspect conversations and end chats with optional feedback.

Pagination totals and response message IDs are optional because the provider response schema does not require them. Page sizes and display order retain number schemas while checking whole-number values. All tools use object input schemas.

## Limits

API access is plan-dependent. The tools return synchronous responses; streaming is not exposed. Bot IDs supplied with a Bot API Token connection must correspond to the token's bot, particularly for file and text uploads. No suitable account-identity endpoint is present in the official API reference.

## Events

The `conversations` group polls [Get All Conversations](https://docs.botsonic.com/reference/get_all_conversations_v1_business_bot_data_conversations_all_get) every 15 minutes. Enable the desired triggers using a Bot API Token from Integrations > REST API, or choose `botId` from `list_bots` with an account key (and `workspaceId` if that bot requires it). A first successful poll establishes a baseline without replaying history.

| Trigger | Output and stable identity |
| --- | --- |
| `conversation_created` | Bot and chat IDs, creation/update timestamps, message count, and available source/status fields. ID uses the bot and chat IDs. |
| `conversation_updated` | Same fields, keyed by bot ID, chat ID, and revision timestamp. This is the latest observed revision, not every edit. |
| `message_created` | Bot ID, chat ID, message ID, creation time, and text; deduplicated by bot, chat, and message ID. Legacy messages without an ID or creation time are omitted. |
| `form_submitted` | Bot ID, chat ID, form ID, submission ID, first observed field timestamp, and the fields visible for that explicit submission. Deduplicated by bot, chat, and submission ID. Skipped submissions and undated submissions are omitted; a user profile record alone is not a submission. |

For example, `message.created` can output `{"botId":"cbdfb866-d561-43af-abb9-729108beb90c","chatId":"a0be19f7-eddc-4aae-bbf1-c6caa48520e1","messageId":"98b58955-777e-4745-a4a6-39b8033b38d6","createdAt":"2026-10-01T10:13:00Z","text":"Hello"}`.

Polls cover at most one hour of conversation revisions at a time, with a one-minute visibility delay and two minutes of overlap. Two complete reads of the numbered pages must agree before publishing. Initial windows over 10 pages of 100 conversations are retried with a narrower time range. Each poll publishes at most 2,000 events. Larger batches resume the same window, including when many messages share a timestamp; the completed cutoff moves only after that window drains. Resuming re-reads conversation snapshots, and an unfinished window that exceeds the page or history limits fails without discarding progress.

Creation, messages, and submissions have separate checkpoints per conversation, so a newer revision can still reveal earlier events. History is bounded to seven days, 4,000 conversations, and 8,000 boundary IDs; high volume can shorten the recovery window. A dense timestamp may use a stable event-key boundary in place of exact IDs, so a message first exposed behind that boundary can be missed. Revisions overwritten between reads and deleted or inaccessible history can also be missed. The Zapier form trigger and the Request Callback inbox feature do not provide the delivery mechanism for these events.

## Provider references

- [REST API guide](https://docs.botsonic.com/docs/rest-api)
- [Account API keys](https://docs.botsonic.com/docs/your-api-keys)
- [Bot discovery](https://docs.botsonic.com/reference/get_all_bots_v1_business_bot_all_get)
- [Bot API token retrieval](https://docs.botsonic.com/reference/get_bot_api_key_v1_business_bot__bot_id__bot_api_key_get)
- [Business response generation](https://docs.botsonic.com/reference/generate_sync_or_streaming_response_v1_business_botsonic_post)
- [Starter presets](https://docs.botsonic.com/reference/get_all_starter_presets_by_bot_id_v1_business_bot_starter_presets_all_get-1)
