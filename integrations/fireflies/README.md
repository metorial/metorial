# <img src="logo.jpg" height="20"> Fireflies

Record, transcribe, and analyze meeting conversations from platforms like Zoom, Google Meet, and Webex. Retrieve, search, and manage meeting transcripts with AI-generated summaries, action items, sentiment analysis, and keywords. Upload audio files for transcription. Ask questions about meetings using the AskFred AI assistant. Add a bot to live meetings for automatic recording, pause and resume recordings, and create live action items or soundbites. Manage users and teams, organize meetings into channels, and query contacts.

## Meeting events

Set up the receiver with the Fireflies account email, then save its HTTPS URL and signing secret in [Fireflies Webhooks V2](https://docs.fireflies.ai/graphql-api/webhooks-v2) using that same account. Enter the generated signing secret on the connection as well. Select `meeting.transcribed`, `meeting.summarized`, or `meeting.bot_joined`. Each notification identifies the meeting, for example `{"meetingId":"ASxwZxCstx","deliveryTimestamp":1710876543210}`. Retries reuse the event ID; updated notes can generate a new event when resends are enabled. See the [event setup and delivery limits](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
