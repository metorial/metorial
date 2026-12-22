# <img src="logo.png" height="20"> BaseLinker

Manage BaseLinker orders, products, inventory stock and prices, courier shipments, shipping label downloads, and order returns. Discover catalogs, warehouses, price groups, statuses and courier accounts, read external storage products, and retrieve recent order journal events.

API tokens are generated in Account & other → My account → API. Journal access must be enabled in the account API settings. The legacy return update/delete modes retain their original API requests and require account-specific verification.

## Triggers

New orders, order payments and order status changes are checked every 15 minutes from the order journal. Enable the journal in the account API settings first; it keeps only the last three days of events. The first check only records the current position.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
