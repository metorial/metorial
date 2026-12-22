# <img src="logo.svg" height="20"> Toggl

Track time spent on tasks and projects with Toggl Track. Create, inspect, update, stop, and delete time entries. Manage projects, clients, tags, and tasks, and retrieve projects or clients by ID. Discover available workspaces with `get_workspace` and inspect the authenticated account with `get_me`. Workspace operations use the account's default workspace unless a workspace ID is provided. Summary and detailed reports support date ranges and project, client, tag, user, and billable filters; detailed reports return pagination cursors for subsequent pages. Tasks and some billing or reporting features require an eligible plan.

Authentication uses the Toggl Track API token from your profile. No workspace ID is required at connection setup. Existing connections retain their saved workspace default when available.

## Events

Enable **Time Entry Changed** to watch the connected user's time entries every
15 minutes using the [Toggl Track API](https://engineering.toggl.com/docs/track/api/time_entries/).
This does not watch other workspace members' changes. If Toggl returns its
1,000-entry limit, that poll reports a coverage gap and restarts tracking
from the current time.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
