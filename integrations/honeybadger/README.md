# <img src="logo.png" height="20"> Honeybadger

Search and manage application errors, notices, comments, projects, teams, and environments. Manage uptime checks and scheduled-job check-ins, view outages and deployment records, and query Insights. Report errors, events, deployment records, and check-in pings. US and EU accounts are supported. Discover account/project IDs and follow returned pagination links. Reporting may trigger project alerts, deployment reports may resolve errors, and team invitations send email.

## Project events

Enable `error_created` in `project_events` and select a project visible to your
existing personal Data API token. No extra token or webhook setup is needed.
The source checks every 15 minutes for newly created errors, not repeat
occurrences of known errors. It starts without replaying history.
See the [Errors API](https://docs.honeybadger.io/api/faults/).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
