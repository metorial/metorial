# Clockify

Track work hours, start and stop timers, and manage projects, tasks, clients, tags, and user groups. Discover accessible workspaces, inspect the authenticated user, and retrieve individual projects and time entries. Generate paginated detailed reports and grouped summary reports. Manage invoices, submit or review time off requests, and create expenses with receipt files.

Choose the workspace's data region when connecting with an API key. Call `get_workspaces`, then pass a returned `workspaceId` to workspace tools. Existing connections with a stored workspace ID can continue omitting that input. Features and permissions depend on the Clockify workspace plan and the authenticated user's role.

## Events

Enable **Time Entry Changed** and select a workspace in the connected API key's
data region. It checks the [Clockify Entity Changes API](https://docs.clockify.me/#tag/Entity-Changes:-Use-cases)
every 15 minutes for visible time entry revisions. Connections with a saved
legacy region still use it unless the API key specifies a region. Large
change windows continue across polls.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
