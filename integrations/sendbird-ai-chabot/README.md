# Sendbird AI Chatbot

Create, update, list, retrieve, and delete Sendbird bots. Discover a bot's joined group channels, send text messages, retrieve messages by ID, and start or stop typing indicators.

Authenticate with a Sendbird application API token and Application ID from Dashboard > Settings > Application > General. Existing connections with the Application ID in configuration remain supported.

AI configuration and the existing non-streaming AI-reply tool depend on compatible AI chatbot feature access. Knowledge sources, functions, welcome messages, and suggested replies are managed in the provider dashboard; this integration does not expose those operations. Delight AI in-app channels use a different API hostname and are outside this integration's current scope.

Enable `bot_message_received` or `bot_message_sent` by selecting the `botUserId`
from `list_bots` and a joined `channelUrl` from `list_bot_channels`. The
triggers read [Sendbird message history](https://docs.sendbird.com/docs/chat/platform-api/v3/message/messaging-basics/list-messages)
every 15 minutes without replacing an existing bot callback. Results include
the bot and channel IDs, message ID, direction, and message snapshot. Repeated
reads use the same event ID.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
