# Respond.io API specification

The integration uses the Respond.io Developer API v2 at `https://api.respond.io/v2` with a workspace API access token sent as `Authorization: Bearer <token>`. Generate tokens under **Settings > Integrations > Developer API**. Developer API access requires Growth Plan or above.

Contacts are addressed with `id:`, `phone:`, or `email:` identifiers. Tools that accept a contact ID construct the `id:` prefix automatically. Create Contact requires a first name and looks up the new profile after the creation acknowledgement. Custom-field input maps are sent as arrays of `{ name, value }` entries; Get Contact returns them as a key-value map.

List Contacts sends `search`, `timezone`, and `$and`/`$or` filter groups. The existing `eq` and `ne` operator aliases map to `isEqualTo` and `isNotEqualTo`. Set the category for tag or lifecycle filters; the `tag` field defaults to the contact-tag category. List operations return the next cursor extracted from the provider pagination URL.

Send Message supports text and media URLs. Send Template Message sends `languageCode` and template components. Simple body parameters may be supplied through `templateParameters`; use `templateComponents` for complete header, body, footer, or button components. Get Message retrieves message content, sender metadata, and delivery history. List Contact Channels discovers channel IDs and latest interaction timestamps.

Conversation management uses `/conversation/status` with `open` or `close`; assignment uses `/conversation/assignee` with a numeric user ID or `null`. Workspace discovery uses the singular `/space/user`, `/space/channel`, and `/space/custom_field` endpoints.

## Message events

On Advanced plans and above, open **Workspace Settings → Integrations → Webhooks**
in Respond.io and create or copy the signing key. Use **List Workspace Resources**
with resource type **Channels** to find the connected channel ID. Complete event
setup with the signing key and channel ID before saving or testing the callback
URL. In Respond.io, add the URL for **New Incoming Message**, **New Outgoing
Message**, or both. Disable or delete those entries in Respond.io to stop
deliveries. A registration accepts one channel; its workspace connection must
be able to list that channel.

`message_received` selects `message.received`; `message_sent` selects `message.sent`.
The output includes the webhook event ID, channel ID, contact ID, message ID,
message type, and nested message, including any reply or delivery data included
by the provider. Example abbreviated output:

```json
{
  "eventType": "message.received",
  "eventId": "2bfe3c89-a074-4188-98cf-909c5b07eff3",
  "channelId": "1",
  "contactId": "1",
  "messageId": "1726740558441000",
  "messageType": "text",
  "message": {
    "messageId": 1726740558441000,
    "timestamp": 1726740558441,
    "message": { "type": "text", "text": "Message text" }
  }
}
```

Deliveries are checked using the provider signature and channel ID. The provider
does not sign a delivery timestamp; retries use `event_id`, and duplicate IDs
are suppressed for 24 hours. Respond.io expects HTTP 200 within five seconds,
retries at 30, 60 and 90 seconds, and can disable a webhook after more than 30
errors in 30 minutes. The provider allows 35 endpoints per organization. No
historical replay or other workspace event types are included.

## Sources

- [Developer API guide](https://respond.io/help/integrations/developer-api)
- [API reference](https://developers.respond.io/)
- [Provider TypeScript SDK](https://github.com/respond-io/typescript-sdk)
- [Contact client](https://github.com/respond-io/typescript-sdk/blob/master/src/clients/contact.ts)
- [Conversation client](https://github.com/respond-io/typescript-sdk/blob/master/src/clients/conversation.ts)
- [Messaging client](https://github.com/respond-io/typescript-sdk/blob/master/src/clients/messaging.ts)
- [Workspace client](https://github.com/respond-io/typescript-sdk/blob/master/src/clients/space.ts)
- [Webhook setup and plan limits](https://respond.io/help/integrations/webhooks)
- [Webhook signing, delivery, and quota](https://developers.respond.io/docs/webhooks/lwocem4sq812x-overview)
- [Incoming message payload](https://developers.respond.io/docs/webhooks/5edb782537996-new-incoming-message)
- [Outgoing message payload](https://developers.respond.io/docs/webhooks/5f71ee4218268-new-outgoing-message)
