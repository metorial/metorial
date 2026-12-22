# <img src="logo.jpg" height="20"> Blackboard

Manage Blackboard Learn courses, users, enrollments, course content, grade columns, student grades and assignment attempts. Create course announcements, manage course groups and membership, track attendance, and list or create calendar events. Discover academic terms, calendars, and data sources, and inspect the current connection user.

The connection uses the institution’s Learn instance URL and either user-authorized OAuth or client credentials. Available operations depend on the connected user’s Learn entitlements. Course content tools manage text, folders, and external links; they do not upload files or create assignments.

Learn administrators can enable `assignment_activity` and `assessment_activity` through a [Caliper Event Store](https://docs.blackboard.com/docs/blackboard/caliper/event-store-in-learn). Use the same store API key in webhook setup and on an authorized Client Credentials connection. See [the specification](docs/SPEC.md#caliper-activity) for setup and limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
