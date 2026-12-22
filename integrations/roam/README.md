# Roam

Create, read, update, and delete pages and blocks in a Roam Research graph database of networked notes. Query the graph using Datalog for flexible data retrieval across interconnected pages and blocks. Pull structured data for specific entities, add content to daily note pages, and optionally download one retrieved page as locally generated JSON. Uses backend graph tokens for non-encrypted hosted graphs. Graph names match the visible Roam graph URL. Read-only tokens can read; writes need read+edit permission. Desktop-local and append-only credentials are not interchangeable. No account identity or complete-graph export is claimed.

Daily capture requires an existing exact MM-DD-YYYY page UID; missing pages fail before writing. Write outcomes are read back using exact UIDs. Lost, rejected or partially completed writes can retain graph changes; inspect their original target UIDs before retrying. Deletion does not erase backups, logs or history.

Supports Roam markup syntax including page references, tags, block references, and TODO markers.

## Graph page events

Use the graph name and a graph-owner-issued read-only or read+edit Backend API token for an unencrypted hosted graph. Enable **Page Created** or **Page Edited** to check current page timestamps every 15 minutes after activation. Page edits include the latest observed edit to content on the page, not every edit or a record of deleted pages. See the [Roam developer documentation](https://roamresearch.com/#/app/developer-documentation/page/tIaOPdXCj).

Enable these triggers only on deployments that save polling checkpoints between runs.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
