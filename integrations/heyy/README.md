# Heyy

Manage Heyy contacts, chats, WhatsApp messages, broadcast campaigns, and automations, and inspect your workspace. All requests use Heyy API v3; Heyy scheduled API v2 to stop working on **November 1, 2026** ([notice](https://docs.heyy.io/api-reference/v3/versioning)).

Create an API key in your Heyy workspace under **Settings → API Keys**. Media messages require a file ID from a file already uploaded to Heyy; this integration does not expose a file upload tool.

## Behavior to know

- Broadcasts are Heyy **campaigns** and workflows are **automations**. The automation decides what is sent, so a message template or media ID can no longer be set on a broadcast.
- Campaigns belong to the workspace; `list_broadcasts` returns all of them.
- `trigger_workflow` runs for an existing contact with the given phone number. It stops if no contact or more than one contact has it.
- `list_workflows` with a channel lists only automations whose trigger is set to that channel, and reports how many others there are.
- `update_contact` adds labels. Set `replaceLabels` to remove the ones that are not listed.
- Contact and chat updates that need several requests report what was applied if one fails.
- Labels and custom attributes must already exist before you assign them to a contact.
- `get_business_info` returns no business email, phone number, or address.
- `list_contacts` and `list_chats` return one page at a time; pages start at 0.

## Events

The `message_received` trigger reports inbound messages. One webhook is registered per channel through the Heyy v3 API, and new channels are picked up automatically. Heyy does not sign deliveries, so each receive URL carries its own secret.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
