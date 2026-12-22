# noCRM.io

Manage leads, prospects, and sales pipelines for sales teams. Create, update, assign, filter, duplicate, and delete leads with statuses, pipeline steps, tags, amounts, and reminders. Manage lead comments, page through action history, and request template or custom emails. Create prospecting lists, inspect their columns and prospects, update prospect fields, and convert prospects into leads. List post-sales processes and their task progress. Manage client folders and teams, discover users and their activation status, and retrieve pipeline, activity, category, tag, and field configuration.


API contracts are based on the [official noCRM.io API reference](https://www.nocrm.io/api). Includes read-only tools for verifying connection identity, finding duplicate leads, and listing unassigned leads. Configure the account subdomain during authentication. Identity includes the signed-in user for email/password connections; API keys identify the account. Email requests are asynchronous; an accepted request does not confirm delivery.

## Triggers

Use your noCRM.io connection to watch `lead_changed` for leads you can see.
The [lead list](https://www.nocrm.io/en/api#list-the-leads) is checked every
15 minutes. Events contain the latest observed version, not every edit or
deletion. No webhook setup is needed.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
