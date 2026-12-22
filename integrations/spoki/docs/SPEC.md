# Spoki integration

Spoki is a WhatsApp Business platform for contact management, messaging, and
configured automation workflows.

## Authentication

Requests use the `X-Spoki-Api-Key` header. Obtain an API key from the API
integration section of the Spoki account. The current documented API base URL
is `https://api.spoki.com/api/1/`.

## Supported workflows

- Identify accessible accounts with `list_accounts`.
- Create or update contacts by phone using `contacts/sync/`; update a specific
  contact with PATCH. Retrieve, list, and delete contacts.
- Manage contact tags and list memberships; discover, create, and delete lists.
- Send free-form WhatsApp text messages within the supported conversation
  window. Send approved templates discovered with `list_templates`.
- Discover configured automations with `list_automations`. Start one for a
  contact or for up to 500 contacts. The automation ID is resolved to its active
  API startup step; `webhookUuid` selects a step when there are multiple. The
  startup secret is obtained internally from the automation details.
- Create, update, list, and delete sales deals using the existing deal tools.

## API contract notes

Text and template messages both use `POST /messages/send/`. Text requests use
`type: "Message"`, `content_type: "Text"`, and `text`; template requests use
`type: "Template"` and the numeric `template` ID. Automation starts use
`POST /wh/ap/{uuid}/` or `POST /wh/ap/{uuid}/bulk/` with a `secret` body field.

The current public collection does not describe the existing deal or
contact-tag mutation routes. Those tools remain available for compatibility,
with no assertion that the endpoints were removed. The contact `tags` and
`lists` write fields and contact-list search filters also require live
verification. This refresh has no live-provider verification.

## Message events

Enable callbacks on a connection using an active Spoki API key for one account.
The connection uses that key to create two HTTPS V2 webhooks for the account
and removes them when the final subscriber disconnects. Setup reuses a unique
active V2 hook with a signing secret for the same account, URL, and event,
including after a lost creation response. If setup fails partway through, it
attempts to remove hooks newly created in that attempt. V1 hooks, payload
expansions, and other event families are not configured.

| Trigger | Provider event |
| --- | --- |
| `message_received` | `message.inbound` |
| `message_sent` | `message.outbound` |

These are message notifications, including provider updates, not a history
backfill. For example, an inbound event returns `accountId: 456`,
`messageId: "b78213e075564866807dbd1780eaa09d"`,
`chatId: "6490641ba9a049f49f95f1561c9bbe3c"`, a Unix timestamp in seconds,
and `message` with the provider's nested data, such as `preview.body`.
The event ID combines the account, event type and Spoki `event_uuid`, which is
also used to deduplicate retries for 24 hours. Updates with the same provider
event ID are treated as the same event. The five-minute signature tolerance
applies to the signed delivery timestamp. Spoki retries unsuccessful
deliveries with backoff; these events have not been verified against a live
account.

- [V2 message payloads](https://documenter.getpostman.com/view/21611004/UzBqnPvF#4cd930ef-9847-f8e3-c777-a0c9c74d91fd)
- [Create a webhook](https://documenter.getpostman.com/view/21611004/UzBqnPvF#24636aae-68e8-497d-81a9-0727fb4c4403)
- [List webhooks](https://documenter.getpostman.com/view/21611004/UzBqnPvF#966164e0-f7bf-4705-ad2e-cafc8ea973d2)
- [Signature verification](https://documenter.getpostman.com/view/21611004/UzBqnPvF#90e16d10-0213-035d-45a2-1e39550ca4ce)
- [Retries and delivery diagnostics](https://spoki.com/en/blog/spoki-webhooks-v2-secure-observable-integrations)

## Official documentation

- [API collection](https://documenter.getpostman.com/view/21611004/UzBqnPvF)
- [Spoki API guide](https://support.spoki.com/en/docs/integrations/integrate-spoki-with-any-management-system-via-api/)
