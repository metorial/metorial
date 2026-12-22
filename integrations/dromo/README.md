# Dromo

Manage Dromo import schemas, upload metadata, and headless imports with a backend API key. List uploads and headless imports with pagination, create and update saved schemas with validators and serialized hooks, start imports from a file or JSON records, and download processed JSON results. Headless imports require Dromo's premium Headless add-on.

Enable `upload_completed`, `headless_import_completed`,
`headless_import_needs_review`, or `headless_import_failed` to receive
best-effort notifications about recent imports. See [events](docs/SPEC.md#events)
for the required Dromo features, output fields, and polling limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
