# <img src="logo.png" height="20"> Timely

Discover Timely workspaces and your current user profile. Track and manage time entries for projects, clients, and team members, including timers, notes, labels, and billing status. Manage projects with budgets, hourly rates, and user assignments. Create and organize clients, labels, and teams. Plan upcoming work with task forecasts, lock days to prevent edits, and retrieve time reports filtered by date range, users, projects, labels, and teams.

Call `list_accounts` to find workspace IDs, then pass `accountId` to workspace tools. A sole workspace is selected automatically; existing saved workspace IDs remain usable. Timely permissions and plan features determine which operations are available.

Enable **Project Created** with a Timely OAuth connection and select a workspace you can read. The trigger checks [Timely projects](https://developer.timely.com/) every 15 minutes for creations in the preceding hour. See the [event limits](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
