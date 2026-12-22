# ClickSend

Send SMS, MMS, voice calls, transactional email, and physical letters. Manage contacts and contact lists, discover dedicated numbers and email sender IDs, check the authenticated account and balance, review SMS history and delivery receipts, and retrieve incoming SMS replies.

SMS receipt and inbound-message listing require matching POLL rules in the ClickSend dashboard. Transactional email and Post are available only to existing customers who have access to those services. New customers may need ClickSend approval to send URLs in SMS messages.

## Events

**SMS Received** and **SMS Receipt Received** read the corresponding unread
ClickSend inboxes every 15 minutes. Enable an
[inbound SMS POLL rule](https://help.clicksend.com/en/articles/42270-inbound-messaging-rules)
or [delivery receipt POLL rule](https://developers.clicksend.com/docs/messaging/sms/other/view-sms-receipts)
for the events you want. Events cover the prior 12 hours and never mark items
as read. Each inbox must stay within 500 unread records.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
