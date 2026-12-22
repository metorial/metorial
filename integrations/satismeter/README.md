# <img src="logo.svg" height="20"> Satismeter

Verify project access, discover surveys, list cursor-paged responses and retrieve native statistics. Manage users and their traits, submit controlled events or responses, and read or replace the project's unsubscribe list. API-key access uses Bearer authentication; an optional Write Key is used only for response insertion.

Project and question IDs come from the SatisMeter dashboard. Existing saved project configuration remains supported, while new connections supply projectId on each tool. User deletion anonymizes retained responses. Event acceptance does not mean delivery; unsubscribe replacement changes the entire list. See [the capability and lifecycle guide](docs/SPEC.md).

## Survey response events

Select the Project ID shown in **Settings → Integrations → API** and use that project's REST API Key. **Survey Response Recorded** checks for new response records about every 15 minutes. It starts at activation and identifies each record by project and response ID. Recent records are given two minutes to become visible. It does not report webhook-only dismissal or completion transitions. See the [REST API](https://app.satismeter.com/apidoc) and [webhook guide](https://support.satismeter.com/hc/en-us/articles/6980495785107-Webhooks).

Enable this trigger only on deployments that save polling checkpoints between runs.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
