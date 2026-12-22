# Sendbird AI Chatbot Specification

## Authentication

Use an application master or secondary API token in the `Api-Token` header. New connections store the case-sensitive Application ID with authentication. Existing connections can continue using their stored Application ID configuration. Requests use `https://api-{application_id}.sendbird.com/v3` with a 60-second timeout.

Organization APIs require a different organization credential and are not exposed. Delight AI in-app channels use `svc.delight.ai` and are outside the current hostname scope.

## Available tools

- Create, update, list, retrieve, and delete bots. Bot IDs and nicknames have an 80-character limit. Normal bots require a callback URL; compatible AI bots can instead provide AI configuration.
- Join one or more group channels or leave one/all joined channels.
- Discover joined group channels with pagination and an optional name filter, including empty and hidden channels.
- Send text messages with an optional custom type and retrieve a group-channel message by ID. The send operation returns the actual message ID and creation time.
- Start and stop bot typing indicators in group channels.
- Generate a non-streaming reply through the existing AI chatbot replies endpoint where available. Streaming mode is not supported by this tool.

Existing AI fields and the reply endpoint are retained for compatibility. Current public bot documentation does not fully describe their AI contract, so availability and AI response behavior need confirmation against an enabled application. No endpoint removal is inferred from that documentation gap.

Knowledge source management, function definitions, welcome messages, and suggested
replies are dashboard workflows. There is no streaming-message tool.

## Events

The `bot_message_events` group exposes `bot_message_received`
(`bot.message.received`) and `bot_message_sent` (`bot.message.sent`). Select a
`botUserId` from `list_bots` and its `channelUrl` from `list_bot_channels`, using a
Chat API token and Application ID. Polling checks that the exact selected
channel is in the bot's [joined-only channel list](https://docs.sendbird.com/docs/chat/platform-api/v3/user/managing-joined-group-channels/list-group-channels-by-user)
before reading messages; a pending invitation is not enough. Received messages
come from other senders; when bot privacy is enabled or unknown, only
slash-prefixed messages or explicit bot mentions qualify. The trigger does not
use or change bot callback settings;
[Sendbird's bot callback](https://docs.sendbird.com/docs/chat/platform-api/v3/bot/bot-overview)
includes its reusable verification token in the request body.

Copy the token and case-sensitive Application ID from the same application's
Dashboard settings. During Sendbird's [staged token/host validation](https://sendbird.com/docs/chat/platform-api/v3/prepare-to-use-api#authentication),
a mismatched pair may still return data from the token's application, or fail
with error `400401` where validation is enforced. Bot and history responses do
not independently identify the application. The [application lookup](https://docs.sendbird.com/docs/chat/platform-api/v3/organization/managing-application/get-an-application)
requires a separate organization API key, so these credentials alone cannot
independently verify the pairing.

For example, `bot.message.sent` for a reply with message ID `811` has
`output.messageId: 811`, `output.direction: "sent"`, a millisecond `sentAt`,
the bot and channel identifiers, and the original message snapshot. Application,
bot, channel, and message ID form the stable event and deduplication key.

Polling reads [message history](https://docs.sendbird.com/docs/chat/platform-api/v3/message/messaging-basics/list-messages),
including threaded replies, every 15 minutes after an initial baseline, with a
30-second holdback and a limit of 2,000 messages per window. It requires
persistent checkpoints; a failed or incomplete read does not advance them.
Messages deleted or expired
before a poll, historical edits, typing notifications, and provider-side AI
streaming events are not delivered. The selection follows membership and
privacy at the time of the pre-read check; membership changes during the read
are not an atomic part of the history query.

## Provider references

- [Prepare to use API](https://sendbird.com/docs/chat/platform-api/v3/prepare-to-use-api)
- [Bot overview](https://sendbird.com/docs/chat/platform-api/v3/bot/bot-overview)
- [Send a bot message](https://sendbird.com/docs/chat/platform-api/v3/bot/sending-a-bot-message/send-a-bot-message)
- [List group channels by user](https://sendbird.com/docs/chat/platform-api/v3/user/managing-joined-group-channels/list-group-channels-by-user)
- [Get a message](https://sendbird.com/docs/chat/platform-api/v3/message/messaging-basics/get-a-message)
