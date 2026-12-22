# Bugsnag

Read and manage Bugsnag errors and projects. Search errors and events, update severity and workflow status, inspect diagnostics, trends, pivots, releases, and stability, and manage collaborators, comments, and saved searches.

Use a personal auth token and select the Data Access endpoint matching your dashboard. The project notifier API key is a separate credential used by application SDKs to report events. List tools return a page and, where available, a provider next-page URL.

Enable `error_occurred` in `error_events` to watch a project for new individual
error occurrences. Find its ID with `list_projects`; the connected token needs
read access to that project. The source checks every 15 minutes using the
[Data Access API](https://developer.smartbear.com/bugsnag/docs/data-access)
and starts with new activity. It does not fire for releases, comments, or changes
to an existing error's status.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
