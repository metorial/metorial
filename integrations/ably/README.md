# <img src="logo.svg" height="20"> Ably

Publish realtime channel messages, inspect current presence and message or presence history, enumerate active channels, and retrieve usage statistics. Issue and revoke client tokens with scoped capabilities. Manage Ably apps, API keys, integration rules, queues, and namespaces through the Control API, and discover the current account and token metadata.

## Triggers

- **Message Published** and **Presence Changed** cover all channels of each app.
- Requires a Control API token. Webhook rules (batched, signed) are created and removed automatically, together with a dedicated signing key that grants no access to your channels.
- Very high-volume apps can exceed Ably integration rule limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
