# <img src="logo.svg" height="20"> Turbot Pipes

Manage Turbot Pipes workspaces, connections and organizations, run SQL queries, inspect scheduled pipelines and processes, and retrieve snapshot metadata. Discover accessible resources and queryable schemas, tables and columns. Supports API tokens and enterprise tenant domains.

## Triggers

Pipeline Run Finished (`pipeline_run_finished`) polls every 15 minutes for completed and failed pipeline runs in every workspace the token can access. Canceled and terminated runs are not reported.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
