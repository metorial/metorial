# <img src="logo.jpeg" height="20"> Lemon Squeezy

Manage digital product sales, subscriptions, customers, discounts, webhooks, and license keys. Retrieve stores, products, variants, prices, files, checkouts, webhooks, orders, order items, subscription invoices, subscription items, customers, discounts, discount redemptions, and license keys. Generate custom checkout URLs with pre-filled data, discounts, and custom metadata. Create and archive customers, issue and delete discount codes, refund orders, update license key settings, and create, update, or delete webhooks for Lemon Squeezy event delivery.

## Events

Connect a Lemon Squeezy API key with store and webhook access, select live or test mode to match the key, then enable **Order Events** or **Subscription Events**. Webhooks are configured automatically for stores visible to the key. Supported [event types](https://docs.lemonsqueezy.com/help/webhooks/event-types) are `order_created`, `order_refunded`, `subscription_created`, and `subscription_updated`.

Example: `{"resourceId":"1","storeId":"1","customerId":"1","status":"paid","testMode":false,"createdAt":"2021-08-17T09:45:53Z","updatedAt":"2021-08-17T09:45:53Z"}`. Identical retries share an event ID derived from store, mode, and signed content. Lemon Squeezy supplies no signed delivery timestamp or event ID, so byte-identical changes cannot be distinguished from retries. See [the specification](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
