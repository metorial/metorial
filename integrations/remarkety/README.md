# Remarkety

Send customer, order, product, cart, and custom events to Remarkety. Manage newsletter subscriptions, unsubscribe email and SMS contacts, and upload contact batches with per-contact outcomes.

Connect with a Remarkety API key and Store ID from **Settings > API Keys**. Batch uploads use the user API token in `X-Token`; contact unsubscription uses `x-api-key`.

To receive engagement events, ask Remarkety Support to enable **Outgoing Webhooks** for your store, complete event setup with your Store ID and shared secret, then add the topic-specific HTTPS URLs in **Settings > Outgoing Webhooks**. See the [API specification](./docs/SPEC.md) for supported topics, delivery limits, and examples.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
