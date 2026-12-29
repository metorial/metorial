# <img src="logo.jpeg" height="20"> Kit

Manage email subscribers, send broadcast emails, and automate marketing workflows for creators. Create, update, tag, and segment subscribers. Build and schedule broadcast campaigns with HTML support, audience targeting, performance stats, and link-click reporting. Manage email sequences and their individual email steps, sign-up forms, landing pages, reusable snippets, and published posts. Create and list custom fields for subscriber profiles. Import purchase data and track e-commerce activity. Retrieve email templates, account information, and account-level engagement or growth stats. Set up webhooks to receive notifications for subscriber events such as activations, unsubscribes, bounces, form subscriptions, tag changes, link clicks, sequence completions, and product purchases.

## Subscriber events

Enable the Subscriber Events group on a connected Kit account with API access.
Use OAuth or a V4 API key. A restricted key needs `account:read` and
`subscribers:read`. The endpoint is registered automatically. It receives
`subscriber.created` and `subscriber.unsubscribed` with the same output shape:

```json
{"subscriberId":987654,"emailAddress":"ada@example.com","firstName":"Ada","state":"active","occurredAt":"2026-07-29T14:32:10Z"}
```

The event ID is Kit's event UUID; repeat deliveries use that same UUID in the
account's deduplication window. Delivery begins after activation, with no
historical replay. See [Kit's event reference](https://developers.kit.com/webhooks/event-types).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
