# <img src="logo.png" height="20"> Klipfolio

Manage Klipfolio Klips dashboards, visualizations, data sources and stored data downloads. Discover users, roles, groups and agency clients; manage dashboard access and password-protected published links. This integration uses the Klips REST API, not the separate PowerMetrics APIs.

API keys inherit the permissions of their issuing user. Connector requests, user/client provisioning and publication can consume plan allowances or affect external services and access. Refresh requests are queued; check instance refresh status for completion. Connector property names are available, while their values are concealed to protect credentials.

## Events

Enable **Data Source Refreshed** or **Data Source Refresh Failure Observed** and select an instance from List Data Source Instances. Supply the client ID for a client-managed instance. With `dashboard.library` access, the connection polls [instance refresh information](https://apidocs.klipfolio.com/reference/data-source-instances) every 15 minutes. It reports snapshot changes, not complete refresh history.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
