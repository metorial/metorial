# <img src="logo.jpeg" height="20"> Landbot

Manage chatbot conversations and customers across web, WhatsApp, Messenger, and API channels. Search customer profiles, read complete conversation transcripts, send outbound text with your account API token, and send approved WhatsApp templates. Create or update individual customer fields, assign customers to bot flows, and unassign conversations. Submit inbound text, image, or location messages to an APIchat channel using its channel token. Existing ticket, agent, and channel tools are also available.

## Events

Enable `message_received`, `agent_assigned`, or `agent_unassigned` using the account API token of a teammate who can manage channel hooks. On a plan with [Platform message hooks](https://dev.landbot.io/guides/webhooks), active channels are discovered and registered automatically. Builder previews do not produce events.

Events include the channel and customer IDs, a Unix timestamp in seconds, and the original message. For example, a text message reports `messageType: "text"` and `senderType: "customer"`. The event ID is Landbot's message UUID, which is reused on retries. See [the API specification](./docs/SPEC.md#events) for delivery limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
