# <img src="logo.svg" height="20"> Simple Analytics

Retrieve privacy-focused website statistics and event counts with date ranges, page filters, and exact metadata filters. Export raw page views and events as records or downloadable CSV and JSON files, including custom metadata. List tracked websites and add sites with a timezone, visibility, and label.

The API key is required for private statistics and raw exports. Website management also requires the User ID from your account settings. Adding a website can automatically upgrade the account to a Business or Enterprise plan.

See the official [Stats API](https://docs.simpleanalytics.com/api/stats), [Export API](https://docs.simpleanalytics.com/api/export-data-points), and [Admin API](https://docs.simpleanalytics.com/api/admin) documentation.

## Triggers

Enable **Custom Event Recorded** for the hostname
configured on your connection. The API key must be able to export the site’s
data. The trigger checks the previous hour every 15 minutes; activity that
becomes available later is not recovered.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
