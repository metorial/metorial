# <img src="logo.svg" height="20"> Coinbase

Buy, sell, send, and receive cryptocurrency. Manage Coinbase App wallets and
addresses, view transactions, list payment methods, preview and create Advanced
Trade orders, inspect fills and portfolios, retrieve prices, exchange rates,
candles, market trades, and order books, and manage Coinbase Commerce charges
with a Commerce API key.

## Events

Enable **Account Transaction Created** with Coinbase App OAuth and select a wallet or other account granted at consent. It reads [account transactions](https://docs.cdp.coinbase.com/coinbase-app/track-apis/transactions#list-transactions) every 15 minutes without backfilling existing entries. Pending records are included; later status changes and Commerce charges are not observed.

Example: `{"accountId":"2bbf394c-193b-5b2a-9155-3b4732659ede","transactionId":"4117f7d6-5694-5b36-bc8f-847509850ea4","transactionType":"buy","status":"pending","amount":{"amount":"486.34313725","currency":"BTC"},"createdAt":"2015-03-26T23:44:08-07:00"}`. Retries reuse the account-and-transaction ID. Catch-up depends on Coinbase retaining the transaction history and cursor. See [the specification](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
