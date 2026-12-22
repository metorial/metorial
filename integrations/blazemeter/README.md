# <img src="logo.png" height="20"> Blazemeter

Create, configure, and run performance tests; inspect their results and manage cron schedules. Organize tests across accounts, workspaces, and projects. Manage API monitoring buckets, tests, environments, and test runs with an API Monitoring OAuth connection. Retrieve the current user and monitoring team identifiers. Virtual service and mock transaction operations use a BlazeMeter API key connection.

Performance schedules return a string `scheduleKey` for deletion. API Monitoring bucket creation requires a `teamUuid`, available from `get_current_user`. Reauthorize existing API Monitoring connections to grant the test and bucket scopes used by these tools.

Receive API Monitoring results through [Advanced webhooks](https://help.blazemeter.com/docs/guide/api-monitoring-advanced-webhooks.html) after configuring a team and custom header secret, or observe performance runs ending through the [Masters API](https://help.blazemeter.com/apidocs/performance/masters_list_masters.htm) using a workspace and API key. Monitoring events include `testRunId` and `result: "pass"` or `"fail"`; performance events include `masterId` and `ended`. Each run is deduplicated by its provider ID within the applicable delivery window.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
