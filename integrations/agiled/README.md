# <img src="logo.png" height="20"> Agiled

Manage contacts, projects, tasks, invoices, estimates, contracts, employees, support tickets, products, deals, expenses, and time records in Agiled.

Choose **API Key & Brand** for the existing API tools. Choose **Public API Key** for `get_current_user`, `get_accounts`, and `get_time_entries`; this connection uses the public API key and API base URL shown in Settings → API. The two connection methods expose their corresponding tools.

Public API tools provide token and workspace context, filtered CRM account discovery, and time reporting. The existing tools retain their original request and output contracts. See [the API specification](docs/SPEC.md) for endpoint coverage and verification limits.

Events: new contacts and deals, paid invoices and form submissions. They need the **Public API Key** connection and are set up automatically.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
