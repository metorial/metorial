# TimelinesAI

Send WhatsApp messages to contacts and existing chats, retrieve conversation history, manage chat assignments, labels and notes, upload and retrieve files, list connected WhatsApp accounts, inspect workspace usage, and configure webhook subscriptions.

## Events

New incoming WhatsApp messages (`message_received`) and new chats (`chat_created`) arrive by webhook. The webhooks are created and removed automatically; they count toward the workspace webhook limit. TimelinesAI does not sign deliveries, so each webhook URL carries a secret. Events are deduplicated by message UID and chat ID.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
