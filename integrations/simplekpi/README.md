# SimpleKPI

Connect to the SimpleKPI Classic Developer API to track and manage key performance indicators (KPIs) for business performance management. Create, update, and delete KPIs with configurable frequencies, units, icons, and aggregation methods. Record actual and target values over time, organize KPIs into categories, and assign KPIs to users. Manage users, groups, and organizational structures. Query aggregated KPI data for reporting, filtered by date range, users, KPIs, and group items. Read individual users and KPI entries, and update user-specific KPI targets without removing assignments. Supports KPI data entry with options to set or increment values, and configure measurement units and tracking frequencies.

## Triggers

Enable **KPI Entry Created** or **KPI Entry Updated** with a Classic Developer
API connection. Optionally select a KPI to watch. These triggers check recent
reporting periods every 15 minutes using the [KPI Entries API](https://support.simplekpi.com/Developers/KPIEntries).
They report the latest visible values, not every intermediate edit.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
