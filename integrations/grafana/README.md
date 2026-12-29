# Grafana

Manage dashboards, data sources, alerts, and observability resources in Grafana. Create, update, search, and delete dashboards and folders. Configure data source connections (Prometheus, Loki, Tempo, etc.). Define alert rules, notification policies, contact points, silences, and muting rules. Create and manage annotations to mark events on graphs. Manage users, teams, organizations, and service accounts with role-based access control. Create and share dashboard snapshots. Manage playlists, library elements, and correlations between data sources. For Grafana Cloud, manage stacks, access policies, and cloud-level resources.

## Events

Enable **Alert Firing** or **Alert Resolved** with a Grafana connection that can read the current organization and manage contact points. Grafana 12.0 or later is required. Once the **Alert Events** contact point appears, select it in the alert rule or notification policy you want to monitor. Remove those references before disabling events so Grafana can delete the contact point.

The [Grafana webhook notifier](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/) sends grouped notifications; each included alert produces a separate event such as `{"orgId":1,"contactPoint":"Alert Events …","fingerprint":"c6eadffa33fcdf37","status":"firing","startsAt":"2021-10-12T09:51:03.157076+02:00","endsAt":"0001-01-01T00:00:00Z","labels":{"team":"blue"},"annotations":{},"generatorURL":"https://grafana.example.com/alerting/rule/edit"}`. Repeated notifications reuse the instance, organization, fingerprint, cycle timestamps and status. Muted, suppressed and unsent alerts are not delivered.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
