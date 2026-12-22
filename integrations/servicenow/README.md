# <img src="logo.png" height="20"> Service Now

Manage IT service management records including incidents, problems, changes, and requests. Create, read, update, and delete records across any ServiceNow table. Query, create, read, and update Configuration Items (CIs) with the CMDB Instance API. Browse and submit service catalog requests. Create and search knowledge base articles. Upload, download, list, and delete file attachments on records. Import and transform bulk data from external systems using import sets. Manage users, groups, and role assignments. Trigger and interact with automated workflows and orchestration processes.

## Triggers

Enable **Incident Created** on a connection that can read the Incident table
and its `sys_id` and `sys_created_on` fields. The
[Table API](https://www.servicenow.com/docs/r/api-reference/rest-apis/c_TableAPI.html)
is polled every 15 minutes. No business rule, webhook, or additional grant is needed.

Example: `{"instance":"example","incidentId":"00000000000000000000000000000001","number":"INC0000001","createdAt":"2026-09-10T12:00:21.000Z"}`.
The instance and record ID identify retries. There is no initial backfill;
records deleted or hidden before polling are not observable.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
