# DeskTime

Retrieve employee time tracking and productivity data from DeskTime. Identify the connected employee, access company settings, retrieve employee work hours and productivity data, and inspect tracked project activity. Discover active projects and tasks, create projects with an optional task, and start or stop project time tracking.

Connect with an API key from [DeskTime API settings](https://desktime.com/app/api). Call `get_employees` to discover employee IDs and `get_projects` to find project and task names. Dates use `YYYY-MM-DD`; access depends on the connected account's permissions.

Enable **Project Created** to observe active company projects created in the past hour. The trigger checks the [DeskTime projects API](https://help.desktime.com/hc/en-us/articles/25495195415453-Retrieving-projects-via-API) every 15 minutes using the connected API key.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
