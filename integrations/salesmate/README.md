# <img src="logo.jpeg" height="20"> Salesmate

Manage sales pipelines, contacts, companies, deals, and activities in a CRM platform. Create and update contact and company records, track deals across customizable pipeline stages, schedule activities and tasks, and manage a product catalog. Add notes to contacts, companies, deals, and activities. Create and monitor customer support tickets. Manage users and custom module records. Track email conversations and log communications.

## Triggers

Watch `contact_changed` and `deal_changed` by configuring a Salesmate Smart
Flow with a [webhook action](https://support.salesmate.io/hc/en-us/articles/38138525618969-API-Call-Webhook)
for each module. Complete callback setup first, then enter the supplied URL,
private header, and record fields in the flow. Each event identifies the
workspace, record, and last modification time.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
