# <img src="logo.png" height="20"> AlgoDocs

Connect your AlgoDocs account, discover extractors and folders, upload documents from URLs or base64 content, and retrieve extracted data. Download original documents or available Excel, JSON, XML, TXT, and CSV results.

See [tool details](docs/SPEC.md) and the [official API reference](https://api.algodocs.com/).

## Triggers

Both sources are checked every 15 minutes; the first check only records a starting point.

- Agent run finished: a run ends as success, warning, failed, or stopped. Only the newest 200 runs are read per check.
- Document data extracted: new extracted records from any extractor, for documents uploaded within the last 24 hours of the previous check.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
