# Odoo

Connect to Odoo business data and workflows across CRM, Sales, Accounting, Purchase, Inventory, Projects, and other installed modules. The integration automatically uses Odoo 19+ JSON-2 for current API-key connections and keeps legacy JSON-RPC support for older servers and existing connections.

Discover models and field definitions, verify the connected user, search or count records with Odoo domains, read records by ID, inspect creation defaults, and create, update, archive, restore, or permanently delete records. Download binary Odoo attachments as files, or use focused tools to confirm sales orders, post invoices and vendor bills, confirm purchase orders, mark CRM opportunities won, and complete activities. A guarded public-method tool remains available for workflows that have no dedicated tool.

Available records, fields, and workflow actions follow the installed Odoo modules and the connected user's access rights. External API access may require an Odoo Custom plan.

## Change events

Enable **Contact Changed** or **Sales Order Changed** and select the corresponding model. New and updated records are observed through the connected user's read access every 15 minutes. No Studio rule is required. See the [event contract](docs/SPEC.md#change-events) for setup, output and delivery limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
