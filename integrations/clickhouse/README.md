# <img src="logo.png" height="20"> Click House

Manage ClickHouse Cloud organizations, services, and infrastructure via the REST API. Create, start, stop, and delete analytical database services. Configure scaling policies, replicas, and resource allocation. Manage backups, API keys, and organization members. Create and manage ClickPipes data ingestion pipelines from sources like Kafka, S3, Kinesis, PostgreSQL, and MySQL. Set up query API endpoints from saved SQL queries. Manage private endpoints, retrieve usage and cost metrics, fetch Prometheus metrics, and configure BYOC (Bring Your Own Cloud) infrastructure. Create and manage observability dashboards, alerts, and webhook notifications via ClickStack.

## Events

Enable **Audit Activity Recorded** (`audit_activity_recorded`, group
`organization_audit`) on a ClickHouse Cloud connection whose API key has View
audit logs permission. It checks the [organization audit log](https://clickhouse.com/docs/products/cloud/api-reference/organization/list-of-organization-activities) every
15 minutes and starts with new activity only. Events contain the activity ID,
type, time, and organization, plus service and actor identifiers when available.
The same organization and activity IDs identify a replay. See [the
specification](docs/SPEC.md#events) for delivery limits and an example.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
