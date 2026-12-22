# <img src="logo.jpeg" height="20"> Linkup

Search the web with sourced answers, raw results, or structured JSON. Retrieve webpage and PDF content as markdown, extract images and structured page data, and check account credit balance.

For longer investigations, create a research task and use its returned ID to check progress and retrieve the completed report. List research tasks to discover earlier work and continue through their pagination metadata.

Authenticate with a Linkup API key from your dashboard. Search, fetch, and research requests consume credits according to your account pricing.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Events

A research finished trigger checks every 15 minutes for research tasks of the organization that completed or failed. The first check records a starting point and emits nothing.
