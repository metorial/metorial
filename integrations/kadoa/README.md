# <img src="logo.svg" height="20"> Kadoa

Create and manage extraction workflows using natural-language instructions, retrieve structured records, and inspect run history. Pause, resume, schedule, or update existing workflows, including custom cron schedules and record limits. Start website crawls, monitor their progress, and retrieve individual page content as a downloadable file. Run ad-hoc extractions, discover supported scraping countries, and inspect detected data changes.

Tools: `list_workflows`, `create_workflow`, `get_workflow_details`, `get_workflow_data`, `run_workflow`, `manage_workflow`, `start_crawl`, `get_crawl_results`, `adhoc_extraction`, `get_data_changes`, and `list_locations`.

## Authentication

In the Kadoa team you want to connect, choose the [API key](https://docs.kadoa.com/docs/api-keys.md) with the lowest role that supports what you need:

- **Personal use:** Create a personal key (`kpat-`) in **Settings > API key**. It inherits your role in that team.
- **Shared connections or scheduled jobs:** Ask a team Owner or Admin to create a named service account and a key (`ksa-`) in **Settings > Service accounts**.

Use **Viewer** to read workflows and data. Use **Member** if the connection needs to create or change workflows. Existing shared team keys (`tk-`) still work, but have **Admin** access.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
