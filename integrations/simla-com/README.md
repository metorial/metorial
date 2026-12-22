# <img src="logo.svg" height="20"> Simla.com

Manage individual customers, orders, customer notes, payments, and tasks for eCommerce CRM. Search product catalogs and product groups, discover managers and customer segments, and retrieve configured reference data. Create and edit custom fields and dictionaries, and inspect the connected API key's permissions and accessible stores.

## Change events

Enable **Order Changed** or **Customer Changed** with a key that has `order_read` or `customer_read`, respectively. The events follow [Simla.com change history](https://docs.simla.com/en/Developers/API/APIFeatures/WorkingHistoryAPI) every 15 minutes. If you configure a store code, only entries whose parent record reports that exact store are delivered. If you omit the code, events cover stores visible to the API key. See the [event contract](docs/SPEC.md#change-events) for output and limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
