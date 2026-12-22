# <img src="logo.svg" height="20"> Supportbee

Create, search, and manage customer support tickets. Assign tickets to agents and teams, manage labels and ticket status, send customer replies, and add internal comments. Manage saved response snippets, discover users and forwarding addresses, inspect ticket audit history, and access support performance reports.

## Events

Enable `ticket_created` on an existing SupportBee token connection. It checks the
connected desk every 15 minutes using the [ticket list API](https://supportbee.com/docs/api/reference).
Each event includes the ticket ID, subject, and creation time, for example
`{"ticketId":42,"subject":"Login problem","createdAt":"2026-12-21T18:00:00Z"}`.
The ticket ID identifies repeat observations; tickets predating activation and
other [webhook events](https://supportbee.com/docs/api/using-web-hooks) are not replayed.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
