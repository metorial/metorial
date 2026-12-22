# Coinranking

Access current and historical cryptocurrency prices, coin details, rankings, trending coins, and global market statistics. Search coins, exchanges, and markets. Filter coin lists by symbols, UUIDs, contract addresses, blockchains, tiers, and tags. Discover category and ecosystem tags and available reference currencies, with cursor pagination for coins, tags, and currencies.

## Tools

- Search across coins, exchanges, and markets, optionally selecting suggestion types.
- List and filter coins, with legacy offset and current cursor pagination.
- Get coin details, current or timestamped prices, and price history.
- Get trending coins and global market statistics.
- Discover reference currencies and category or ecosystem tag slugs.

API access and historical depth depend on your Coinranking subscription. Free plans generally allow up to 100 results per page and history up to one year.

## New coin listings

Enable the **Coin Listed** callback with your existing Coinranking API key.
It checks the newest 100 tier 1 and 2 listings every 30 minutes. The first
check establishes a baseline. Each notification includes the Coinranking
UUID, symbol, name, and listing time, for example `Qwsogvtv82FCd` for Bitcoin.
The same listing UUID yields the same event ID. See the
[coin list reference](https://coinranking.com/api/documentation/coins/coins).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
