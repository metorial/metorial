# <img src="logo.svg" height="20"> Timelink

Track time for clients, projects, services, and users. Discover current Timelink
string IDs with `list_records`, retrieve original provider records with
`get_record`, and create, update, or delete records with the `manage_*_record`
tools. Inspect running entries, company-specific required fields, the connected
company, and API token metadata. Legacy numeric-ID tools remain available and
are deprecated in favor of the current tools.

Create an API token under **My Account > API Tokens**. See the
[tool specification](docs/SPEC.md) and [official API documentation](https://api.timelink.io/documentation).

## Triggers

New Time Entry (`time_entry_created`) polls every 15 minutes for time entries created after the trigger is enabled, including newly started timers. Edits and deletions are not reported. A check fails when more than 1,000 entries arrive between two checks.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
