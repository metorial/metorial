# Gladia Integration Specification

Gladia provides pre-recorded and live speech-to-text APIs. This integration uses the current `/v2/pre-recorded` and `/v2/live` endpoints.

## Authentication

For a Gladia Connect API key, select the [workspace region](https://eu.docs.gladia.io/introduction/regions/) when connecting: Europe uses `eu.api.gladia.io` and the United States uses `us.api.gladia.io`. All tools and event lookups use that one host. Existing Classic connections keep using `api.gladia.io`, including migrated Classic keys during their [compatibility period](https://eu.docs.gladia.io/migrations/from-gladia-cloud/#after-the-move). Connect replacement keys using their workspace region. Requests authenticate with the `x-gladia-key` header. There is no OAuth refresh flow.

## Tools

| Tool | Provider operation | Capability |
| --- | --- | --- |
| `upload_audio` | `POST /v2/upload` | Copy a publicly accessible audio/video URL to Gladia and inspect media metadata. |
| `transcribe_audio` | `POST /v2/pre-recorded` | Submit a transcription, optionally wait for completion, and configure supported audio intelligence. |
| `get_transcription` | `GET /v2/pre-recorded/{id}` | Read status, transcript, timestamps, and enabled intelligence; provide generated SRT/VTT files for download. |
| `delete_transcription` | `DELETE /v2/pre-recorded/{id}` | Permanently remove a pre-recorded transcription and its audio. |
| `initiate_live_session` | `POST /v2/live?region=...` | Create a session with matching encoding settings; stream audio through the returned WebSocket URL using an external client. |
| `get_live_session_result` | `GET /v2/live/{id}` | Read live status, transcript, translation, summaries, entities, and sentiment. |
| `list_transcriptions` | `GET /v2/pre-recorded` or `GET /v2/live` | Discover job IDs and metadata using offset pagination, status, and creation-date filters. |
| `delete_live_session` | `DELETE /v2/live/{id}` | Remove a live transcription and recorded audio after streaming ends. |

## Supported configuration

Pre-recorded transcription supports language detection/code switching, diarization, translation, summarization, named entities, sentiment, custom vocabulary, custom spelling, transcript prompts, sentence segmentation, subtitle generation, and per-job POST callbacks. Custom spelling is submitted as a `spelling_dictionary`. Callback URLs enable `callback` and populate `callback_config`.

Classic connections may pass the optional `region` query parameter (`eu-west` or `us-west`) when initiating a live session. Gladia Connect uses the workspace region; omit this input or use a matching alias such as `eu1` or `us1`. It never overrides the connection's region. Live audio supports PCM at 8/16/24/32 bits and A-law or mu-law at 8 bits, the documented sample rates, and 1-8 channels. The callback API supports POST only. Streaming is performed by the client connected to the returned WebSocket URL; these tools do not stream microphone audio themselves.

Existing options for chapterization, moderation, name consistency, and structured data extraction remain in the input contract but cannot be enabled because the current request API does not support them. Use transcript prompts or spelling corrections for those workflows. Callers can retrieve status with `get_transcription` or configure their own provider callback.

## Account events

The manual `account_events` group uses [Gladia account webhooks](https://eu.docs.gladia.io/webhooks/account-webhooks/) (Pro where available). An owner, billing admin, or admin creates a dedicated endpoint under Webhooks, selecting only the connected API key. Use a temporary HTTPS URL you control to obtain the endpoint signing secret. Finish setup with that secret and the [API key fingerprint](https://eu.docs.gladia.io/introduction/key-addresses/) before updating or testing the final receive URL. Update setup when rotating the key or signing secret, and remove the dedicated Gladia endpoint when no longer needed.

| Trigger | Provider event |
| --- | --- |
| `transcription_created` | `transcription.created` |
| `transcription_completed` | `transcription.success` |
| `transcription_failed` | `transcription.error` |
| `live_session_started` | `live.start_session` |
| `live_recording_started` | `live.start_recording` |
| `live_recording_ended` | `live.end_recording` |
| `live_session_ended` | `live.end_session` |

Outputs contain the provider `event`, `resourceId`, and `kind`, e.g. `{ "event": "live.end_session", "resourceId": "0199d7a2-6a10-7c22-8d4e-5f6a7b8c9d0e", "kind": "live" }`. The connected key must be able to read the resource on its configured API host. The signed test event uses an all-zero ID and only checks that the receiver acknowledges delivery; it does not verify resource access. Use the existing result tools for transcripts and metadata; the webhook does not send them. Gladia requires acknowledgement within 30 seconds. Delivery is at least once, can be out of order, and Gladia can retry up to eight attempts across about 28 hours. The event ID is Gladia’s stable message ID; duplicates outside the 24-hour deduplication window may recur.

## Provider documentation

- [Authentication](https://docs.gladia.io/api-reference/authentication)
- [Current OpenAPI contract](https://api.gladia.io/openapi.json)
- [Pre-recorded initiation](https://docs.gladia.io/api-reference/v2/pre-recorded/init)
- [Pre-recorded results](https://docs.gladia.io/api-reference/v2/pre-recorded/get)
- [Pre-recorded list](https://docs.gladia.io/api-reference/v2/pre-recorded/list)
- [Live initiation](https://docs.gladia.io/api-reference/v2/live/init)
- [Live results](https://docs.gladia.io/api-reference/v2/live/get)
- [Live deletion](https://docs.gladia.io/api-reference/v2/live/delete)
- [File upload](https://docs.gladia.io/api-reference/v2/upload/audio-file)
