# Insighto.ai API specification

Insighto.ai builds and operates conversational AI assistants, voice widgets, SMS and WhatsApp messaging, knowledge sources, contacts, forms, and outbound campaigns.

## Authentication

Generate an API key in Settings → API Keys. Keys begin with `in-`. Requests use `https://api.insighto.ai` and the `api_key` query parameter. The [API key guide](https://docs.insighto.ai/settings/api-tokens) explicitly requires query authentication. The generated [reference introduction](https://docs.insighto.ai/api/ragify) also lists Bearer authentication; this integration uses the query scheme documented by both sources.

## Available operations

- `who_am_i`: read the connected account profile.
- `list_assistants`, `manage_assistant`: discover, read, create, update, and delete assistants; inspect linked widgets and knowledge sources.
- `list_widgets`: discover configured deployment endpoints.
- `list_contacts`, `manage_contact`: read contacts, upsert by email or phone, update contact/channel/custom-field data, and delete contacts.
- `list_conversations`, `delete_conversation`: discover conversations by required date range or contact, inspect transcripts, and delete conversations.
- `make_call`, `disconnect_call`, `send_message`: initiate or disconnect a call, or send SMS/WhatsApp messages through configured widgets.
- `list_data_sources`, `manage_data_source`: discover, create, and delete knowledge sources; add text content or link a source to an assistant. File lists describe provider source records.
- `list_forms`, `manage_form`: discover and manage forms and inspect captured responses.
- `list_webhooks`, `manage_webhook`: manage outbound notification endpoints and inspect delivery logs. The provider currently documents one delivery attempt and no HMAC signature.
- `list_campaigns`, `manage_campaign`: discover campaigns, inspect status and schedules, create/update/delete scheduled outbound-call campaigns, attach contacts, and run campaigns through widgets.

## Request and response behavior

Paginated APIs return records in `data.items` and pagination totals in `data.total`. Page numbers begin at 1; ordinary page sizes range from 1 to 100. Existing numeric inputs remain numeric; invalid fractional page values receive an operation error.

Scheduled campaign creation requires a name, start timestamp, and integer scheduling interval. Campaign runs require recipient contact IDs, supplied directly or discovered from a saved campaign. A create/update followed by contact linking can leave the campaign saved if linking fails; inspect the campaign before retrying.

Form creation supplies all required body keys, including nullable trigger instructions and a collection style. Contact upserts send identity fields as query parameters; custom fields are saved through the contact update endpoint. Updating a contact's channel configuration uses `channels`.

The generated reference leaves some response bodies unspecified (including transcripts and messaging), and some legacy fields are absent from its current request schemas. Existing inputs remain available; omitted documentation alone is not treated as endpoint or field removal. Provider acceptance of those legacy fields requires live verification.

## Triggers

- `conversation_created` polls [List Conversations](https://docs.insighto.ai/api/get-list-of-conversations-api-v-1-conversation-get) with the connected API key. Example output: `{"conversationId":"123e4567-e89b-12d3-a456-426614174000","assistantId":"123e4567-e89b-12d3-a456-426614174001","widgetId":"123e4567-e89b-12d3-a456-426614174002","deviceType":"phone","createdAt":"2026-12-21T09:00:00Z"}`.
- `captured_form_created` polls [Captured Forms by Form ID](https://docs.insighto.ai/api/get-caputedform-by-form-id-api-v-1-capturedform-form-id-get). Select one form visible to the connected API key. Example output fields: `submissionId`, `formId`, `conversationId`, `assistantId`, `widgetId`, `fieldValues` (for example `{"first_name":"Joe"}`), and `createdAt`. Conversation, assistant, and widget IDs can be null.

Checks run every 15 minutes; the first successful check establishes a baseline without replaying older records. Event IDs are the conversation or submission IDs. A one-hour overlap handles recently delayed records. Conversation checks use the documented descending order to stop after crossing the window, so older same-day rows need not be scanned. Each check reads up to ten pages of 100 rows and fails without advancing if the window needs more pages. The form endpoint has no date filter or documented order, so for forms with over 1,000 stored submissions each check reads the first and last five pages. Deletions before observation and records visible only after the overlap can be missed.

Closure, updates, and captured intents are not emitted. The provider [does not sign outbound webhooks](https://docs.insighto.ai/settings/webhooks). Authenticated [webhook logs](https://docs.insighto.ai/api/read-webhookloglist-api-v-1-outbound-webhook-webhook-id-logs-get) expose delivery records but document no ordering, date filter, or stable pagination cursor for resuming a poll safely. The provider also [does not currently emit `conversation.updated`](https://docs.insighto.ai/webhooks-reference/conversation-updated).

## Official reference

- [API reference](https://docs.insighto.ai/api/ragify)
- [Current account](https://docs.insighto.ai/api/get-my-data-api-v-1-user-get)
- [Contact upsert](https://docs.insighto.ai/api/upsert-contact-by-email-or-phone-number-api-v-1-contact-upsert-post)
- [Campaign creation](https://docs.insighto.ai/api/create-campaign-api-v-1-campaign-create-post)
- [Campaign run](https://docs.insighto.ai/api/run-campaign-api-v-1-campaign-run-widget-id-post)
- [Outbound webhook behavior](https://docs.insighto.ai/settings/webhooks)
