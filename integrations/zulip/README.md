# Zulip

Send, search, retrieve, edit, and delete Zulip messages. Manage channel subscriptions, channel properties and topics, reactions, personal message flags, user groups, status, presence, and invitations. Read the connected account profile, server settings, and personal subscription preferences. Upload files for sharing in messages and list uploaded file metadata.

## Events

New Message polls every 15 minutes for messages in the connected account's combined feed, including channel and direct messages and messages the account sent (`isOwnMessage`). The first check only records the latest message ID. No setup is required. Edits, deletions, and messages in channels joined later are not reported.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
