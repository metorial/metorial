# CoinMarketCap

Retrieve cryptocurrency listings, latest quotes, metadata, trading pairs, exchange listings and metadata, global market metrics, and supported fiat currencies. Discover stable cryptocurrency and exchange IDs, convert amounts using current or plan-supported historical rates, and monitor the connected API key's plan limits and usage.

Authenticate with a CoinMarketCap Pro API key. Endpoint access, conversion currencies, historical conversion range, and rate limits depend on the key's API plan. Choose the production or sandbox environment when connecting.

## New cryptocurrency listings

Enable the **Cryptocurrency Listed** callback on a production Startup,
Growth, Professional, or Enterprise key. It checks the newest 250 listings
every 15 minutes. The first check establishes a baseline. Each event includes
a stable CoinMarketCap ID, name, symbol, slug, and listing date (for example
ID `1`, symbol `BTC`). Retries of the same listing use the same event ID.
See the [new listings reference](https://coinmarketcap.com/api/documentation/pro-api-reference/cryptocurrency#operation/getV1CryptocurrencyListingsNew).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
