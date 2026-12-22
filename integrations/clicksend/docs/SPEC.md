# ClickSend Integration

## Authentication

Use your ClickSend API username and API key with HTTP Basic authentication. API requests use `https://rest.clicksend.com/v3`. No global configuration is required. `get_account` identifies the authenticated account and reports its balance.

## Supported tools

- Messaging: `send_sms`, `send_mms`, `send_voice`, `send_email`, and `send_letter`.
- SMS tracking: `get_sms_history`, `get_sms_receipts`, `list_inbound_sms`, and `cancel_scheduled_sms`.
- Contact lists: `list_contact_lists`, `create_contact_list`, and `delete_contact_list`.
- Contacts: `list_contacts`, `create_contact`, `update_contact`, and `delete_contact`.
- Discovery: `get_account`, `list_dedicated_numbers`, and `list_email_addresses`.

SMS, MMS, and voice send outputs report the provider's queued count; a queued message is not proof of delivery. `get_sms_receipts` accepts a message ID to retrieve a specific receipt, including read receipts. Receipt listing and inbound-message listing require dashboard rules with their action set to POLL.

All recipients in one MMS request must use the same media file URL. Send different media files in separate requests. Letter recipients require a saved return address ID. Transactional email sender IDs come from `list_email_addresses` and must be verified.

Transactional email and Post are no longer offered to new customers. New customer SMS messages containing URLs may require account approval.

## Events

- **SMS Received** (`sms.received`): enable an inbound SMS rule with action
  **POLL**. Example output:
  `{"id":"D2F2BCC3-6558-4DAA-858E-AD7529CC809C","receivedAt":1722997250,"from":"+61123456789","to":"+61113456789","body":"reply","originalMessageId":"1EF54639-F16D-681E-947A-4F4FCDFD2B87"}`.
  The inbound message ID identifies the event, including when multiple rules produce copies.
- **SMS Receipt Received** (`sms.receipt_received`): enable an SMS delivery
  receipt rule with action **POLL**. Example output:
  `{"messageId":"D6D16B28-46AC-484A-AB0A-A08CD08EF75C","occurredAt":1722565661,"statusCode":"201","statusText":"Success: Message received on handset."}`.
  The message ID, status code, and receipt timestamp identify the event.

The [inbound](https://developers.clicksend.com/docs/messaging/sms/other/view-inbound-sms)
and [receipt](https://developers.clicksend.com/docs/messaging/sms/other/view-sms-receipts)
APIs are polled every 15 minutes. The first poll sets the starting point. Later
polls report items received after it, within the last 12 hours, that are still
unread. Each inbox is limited to 50 pages of 100 unread
records. The integration does not mark entries as read. If an inbox grows
past the limit, mark older items as read in ClickSend, without marking new
items before their first poll. ClickSend supplies page numbers, not a cursor:
concurrent changes to the inbox can shift records, so this is not a replay feed.
Messages received before enabling the matching **POLL** rule are not available.

## Official documentation

- [API introduction and authentication](https://developers.clicksend.com/docs)
- [SMS](https://developers.clicksend.com/docs/messaging/sms)
- [MMS](https://developers.clicksend.com/docs/messaging/mms)
- [Voice](https://developers.clicksend.com/docs/messaging/voice-messaging)
- [Email](https://developers.clicksend.com/docs/messaging/email)
- [Letters](https://developers.clicksend.com/docs/post/letters)
- [Contact lists](https://developers.clicksend.com/docs/contacts/lists)
