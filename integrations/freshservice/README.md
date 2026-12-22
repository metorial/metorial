# <img src="logo.svg" height="20"> Freshservice

Manage IT service management (ITSM) operations including tickets, incidents, problems, changes, releases, and assets. Create, update, filter, and resolve tickets and service requests with conversations, approvals, and time entries. Track and manage IT assets with lifecycle management, relationships, software tracking, and search. Handle change management with approval workflows, maintenance windows, and impact analysis. Manage problems with root cause analysis and linked changes. Create and organize knowledge base articles with multilingual support and publishing workflows. Manage projects with tasks, sprints, and dependencies. Handle employee onboarding/offboarding lifecycle workflows. Configure on-call schedules, escalation policies, and alert management for IT infrastructure monitoring. Manage contracts, purchase orders, vendors, departments, locations, and SLA policies. Operate public-facing status pages with incident and maintenance updates. Manage agents, requesters, groups, and roles. Support service catalog items and custom objects for extending data models.

## Events

Enable **Ticket Created** on a Freshservice connection with an API key or
OAuth ticket-read access. It checks the primary workspace every 15 minutes
without backfill and identifies each event by the service desk and ticket ID.

Example: `{"ticketId":20,"workspaceId":2,"subject":"Printer offline","status":2,"priority":1,"createdAt":"2026-12-21T18:00:00Z"}`.

This is a best-effort list scan, not ticket history. Deleted, spam, or otherwise
invisible tickets may be missed, and concurrent list changes can affect paging.
See the [Freshservice ticket list reference](https://api.freshservice.com/v2/#view_all_ticket).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
