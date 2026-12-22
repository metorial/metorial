# <img src="logo.svg" height="20"> Benchmark Email

Manage campaigns and subscribers in Benchmark Email Classic using its REST API v3 and an Admin API token. Create and update campaign content, schedule delivery, duplicate campaigns, manage contact lists and individual contacts, and read aggregate and contact-level campaign reports. Discover custom-field labels with `get_contact_list` and inspect the connected account with `who_am_i`.

This connection uses `https://clientapi.benchmarkemail.com` and the `AuthToken` header. The newer Benchmark Email platform at `benchmarkemail.io` uses a separate API and API-key format.

Select a Classic contact list to detect contacts that become visible between 15-minute scans. The first scan establishes the baseline without sending events. See the [integration reference](docs/SPEC.md) for limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
