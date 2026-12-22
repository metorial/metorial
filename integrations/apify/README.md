# <img src="logo.jpeg" height="20"> Apify

Run, schedule, and manage web scraping and browser automation Actors. Start Actor runs synchronously or asynchronously with custom input and runtime options. Create reusable Actor tasks with saved configurations. Store and export scraped data in datasets (JSON, CSV, XML, Excel). Manage key-value stores for files, screenshots, and configuration. Handle request queues for URL crawling. Schedule recurring Actor runs using cron expressions. Configure webhooks for run and build events. Trigger and manage Actor builds. Retrieve account and usage information.

## Actor run events

Enable `actor_run_finished` (`actor_runs`) with an API token that can
[list your Actor runs](https://docs.apify.com/api/v2/actor-runs-get). No
webhook setup is needed. The event reports run, Actor and optional task IDs,
timestamps, and the terminal status. Polling runs every 15 minutes; it looks
at runs started in the past 24 hours and does not backfill completions from
before activation. See the [event contract and limits](docs/SPEC.md#actor-run-finished-trigger).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
