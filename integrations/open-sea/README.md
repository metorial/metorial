# <img src="logo.png" height="20"> Open Sea

Retrieve OpenSea NFT metadata, collection details and statistics, wallet holdings, account profiles, marketplace events, listings, and offers. Browse paginated results and request NFT metadata refreshes.

## Collection activity

Connect an OpenSea API key, enable Collection Activity, and choose a collection slug using List Collections. Watch sales, transfers, mints, listings, and offers. The [OpenSea events API](https://docs.opensea.io/reference/list_events_by_collection) is checked every 15 minutes; the first check establishes the starting point. Each result includes the collection, chain, event timestamp, and available NFT, order, and transfer identifiers. See [the specification](docs/SPEC.md#collection-activity-events) for delivery and deduplication limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
