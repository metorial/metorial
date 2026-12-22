# <img src="logo.jpeg" height="20"> Browserbase

Create and manage cloud-hosted headless browser sessions for web automation. Configure sessions with proxy settings, regional selection, timeouts, and stealth mode for anti-detection. Persist browser state across sessions using contexts. Upload Chrome extensions and files to sessions, list and retrieve session downloads through Slate attachments, search and fetch web pages through Browserbase, inspect live sessions, and retrieve project usage data.

## Events

Enable the desired trigger on a connection with the matching Browserbase project ID and API key. A dedicated HTTPS webhook receives blocked navigation-policy decisions and terminal Function invocation and build events. Outputs contain resource IDs and timestamps, not blocked URLs; for example, `{"projectId":"project_123","sessionId":"session_123","decidedAt":"2026-11-23T18:04:12.250Z","frameType":"top_frame","reason":"category_rule"}`. Redeliveries retain the same project-scoped event ID; delivery order is not guaranteed. See the [event catalog](https://docs.browserbase.com/platform/webhooks/event-types) and [full event options](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
