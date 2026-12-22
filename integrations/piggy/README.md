# <img src="logo.png" height="20"> Piggy

Manage Piggy (Leat) loyalty contacts, identifiers, rewards, promotions, vouchers, gift cards, prepaid balances, and automations. Discover shops and contact attributes, preview loyalty credits, browse transaction history, and reverse credit, prepaid, or gift card transactions.

Connect with a Personal Access Token from a Private App in the business dashboard. Existing client-credentials OAuth connections remain supported. A default shop is optional; use `list_shops` to discover shops and provide a shop UUID with operations that need one.

Triggers report new contacts and received loyalty credits. Webhook subscriptions are set up automatically, unless the account already has a subscription for that event.

See [API coverage and usage](docs/SPEC.md) for available operations and provider constraints.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).
