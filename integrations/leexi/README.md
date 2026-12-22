# Leexi

Transcribe, analyze, and summarize calls and meetings using AI. List users and teams in a workspace. Retrieve call transcripts, summaries, and AI-generated content such as chaptering and topics. Create calls by uploading recordings via presigned URLs. Manage meeting events with scheduling, participants, and recording preferences. Launch the AI meeting assistant to join active conferences.

List and retrieve call notes, including their translations, and update a note's translated text for an existing locale. Recording upload requests return the URL, recording key, and required PUT headers. Call details include word-level transcripts and AI-detected topics.

API keys use Basic authentication and must have the permission scopes required by the selected tools. Calls and call notes are restricted to the key's configured access scope. See the [official API reference](https://docs.public-api.leexi.ai/reference/public-api) and the [capability guide](docs/SPEC.md).

Enable **Call Processed** to receive an event when Leexi finishes the transcript and AI insights. Create a webhook in Leexi and pair it with the receiving API key; see the [setup steps and delivery limits](docs/SPEC.md#triggers).

Enable **Call Created**, **Call Updated**, or **Meeting Event Created** to watch changes with the API key alone. These checks run every 15 minutes; meeting events require `read_meeting_events`.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
