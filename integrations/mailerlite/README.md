# <img src="logo.jpeg" height="20"> Mailer Lite

Manage email marketing subscribers, campaigns, automations, signup forms, and webhooks. Create, update, and segment subscribers into groups with custom fields. Build and send email campaigns (regular, A/B split, resend) with scheduling and activity reporting. List and monitor marketing automations and their subscriber activity. Inspect signup forms and track form submissions. Configure webhooks to receive real-time notifications on subscriber events (created, unsubscribed, bounced, spam reported) and campaign events (sent, opened, clicked).

## Subscriber and campaign events

Enable Subscriber and Campaign Events with an API key from an active,
non-Classic MailerLite account. Account verification needs one readable campaign
(a draft is enough) or an email step in the first 30 listed automations.
If neither is available, no destination is registered. Otherwise, setup
registers it automatically for `subscriber.created` and `campaign.sent`.

```json
{"campaignId":"100000000000000000","name":"Campaign name","totalRecipients":1000,"sentAt":"2024-07-01T01:01:01.000000Z"}
```

Event IDs combine account, event type, and subscriber or campaign ID so
retries share an ID. There is no historical replay. See
[MailerLite's webhook reference](https://developers.mailerlite.com/docs/webhooks.html).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
