# <img src="logo.svg" height="20"> Sendbird

Manage users, group channels, open channels, and messages in a Sendbird Chat application. Create and update user profiles, invite or remove channel members, send text, file, or admin messages, and retrieve, edit, delete, or search messages. Block users, ban or mute channel members, and freeze or unfreeze channels.

Message search requires the application's message search feature and exactly one search scope: a group channel URL or a user ID. Message timestamps use Unix milliseconds; channel creation timestamps use Unix seconds.

Enable `channel_created` with a channel type, or `message_sent` with a channel type
and URL from `list_group_channels` or `list_open_channels`. A Chat application
token and Application ID are sufficient; no provider webhook settings change.
Events are polled every 15 minutes. A message event includes `channelUrl`,
`messageId`, `sentAt`, and the message snapshot; repeated reads use the same event
ID. See the [Channel API](https://docs.sendbird.com/docs/chat/platform-api/v3/channel/listing-channels-in-an-application/list-group-channels)
and [Message API](https://docs.sendbird.com/docs/chat/platform-api/v3/message/messaging-basics/list-messages).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
