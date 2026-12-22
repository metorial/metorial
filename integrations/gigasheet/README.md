# <img src="logo.png" height="20"> Gigasheet

Upload, manage, and manipulate large-scale spreadsheet datasets (CSV, JSON, log files) in the cloud. Create, copy, rename, move, and delete sheets and folders. Modify data at cell, row, and column levels including formulas, column splitting, type changes, and find-and-replace. Build complex filters with AND/OR logic, regex, and wildcards. Aggregate and group data like pivot tables. Create and manage named views. Export datasets with optional filters applied and download via pre-signed URLs. Share files with configurable permissions and create live shareable links. Enrich data using built-in providers (email validation, geolocation) or custom HTTP enrichments. Detect and delete duplicate rows. Perform cross-file lookups (VLOOKUP-style joins). Interact with data via an AI chat assistant and AI formula builder. Add and manage comments on cells and columns. Retrieve audit and activity history for datasets. Retrieve the current user and discover existing exports.

To receive `sheet_activity_recorded` events, select a sheet handle using a
Gigasheet API key with access to that sheet's [Sheet History](https://support.gigasheet.com/support/solutions/articles/69000851592-sheet-history).
This best-effort poll reports recorded data changes, not changes to views.
See [events](docs/SPEC.md#events) for output and timing details.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
