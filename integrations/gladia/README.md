# Gladia

Transcribe audio and video URLs with asynchronous or real-time speech recognition. Discover transcription jobs, retrieve transcripts and audio intelligence, and delete pre-recorded or live results. Configure speaker diarization, translation, summaries, sentiment, entities, custom vocabulary, spelling corrections, and transcript prompts. Receive generated SRT/VTT subtitles as downloadable files. Live sessions return a WebSocket URL for an external audio-streaming client.

For Gladia Connect, choose the [region of the workspace that issued your API key](https://eu.docs.gladia.io/introduction/regions/). Existing Gladia Classic connections keep using the Classic API.

## Events

Gladia [account webhooks](https://eu.docs.gladia.io/webhooks/account-webhooks/) can notify you when pre-recorded transcriptions are created, completed, or fail, and when live sessions or recordings start or end. In Gladia Connect, an owner or admin on a plan with account webhooks must create a dedicated endpoint restricted to the connected API key. Finish setup with its signing secret and API key fingerprint before changing it to the final receive URL. The signed test event checks delivery only; a real event also requires the connected key to read the job or session.

For example, a completed job produces `{ "event": "transcription.success", "resourceId": "0199d7a2-6a10-7c22-8d4e-5f6a7b8c9d0e", "kind": "pre-recorded" }`. Redeliveries reuse the Gladia message ID; events may arrive out of order. See [the specification](docs/SPEC.md#account-events) for all trigger keys and delivery limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
