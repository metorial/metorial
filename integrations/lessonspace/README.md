# <img src="logo.svg" height="20"> Lessonspace

Create and manage virtual classroom spaces for online tutoring and teaching. Launch spaces with configurable whiteboards, video conferencing, and document editing. Generate per-user join URLs with customizable roles, permissions, and feature toggles. Manage sessions, retrieve session recordings, transcriptions, and AI-generated lesson summaries. List and manage organisation users. Permanently delete session or space recordings for retention workflows. Configure space branding, theming, locale, and access restrictions.

Connect with an API key from Settings > Developer; no organisation ID is needed. Transcript downloads contain the complete JSON file, and recording viewing links report whether playback is ready. See [supported tools and API behavior](docs/SPEC.md).

## Session events

Enable Session Ended on an organisation API key connection to check the
[session list](https://www.thelessonspace.com/docs/api) about every 15 minutes.
No Space webhook settings are changed. See [event details](docs/SPEC.md#session-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
