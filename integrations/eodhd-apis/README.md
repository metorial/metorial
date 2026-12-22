# EODHD APIs

Retrieve historical and intraday prices, delayed quotes, company fundamentals, news and sentiment, dividends and splits, insider transactions, financial calendars, stock screening, technical indicators, macroeconomic indicators, economic events, exchange details, and account API usage.

Connect with the API token from your EODHD dashboard. Available datasets and request costs depend on your subscription.

The 19 read-only tools cover price research, fundamentals, discovery, news, calendars, technical analysis, economic releases, exchange schedules, and account usage. The options tool retains the legacy options endpoint; newer US Options Marketplace data uses a separate API contract. Streaming WebSocket feeds are not exposed by this integration.

Enable **Financial News Article** with access to the Financial News API and select one ticker or topic. It checks every 15 minutes. See the [event behavior and outputs](docs/SPEC.md#events).

See [the integration specification](docs/SPEC.md) and [EODHD documentation](https://eodhd.com/financial-apis/).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).
