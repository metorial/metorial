# <img src="logo.png" height="20"> Demio

Discover webinar events and sessions, register participants, and retrieve attendance reports on Demio. Find session IDs and schedules, generate registrants' unique join links, retrieve registration field values, and filter participant reports by attendance status. Verify API access with the connection check.

Connect using your API key and API secret from Account Settings > API. See the [integration specification](docs/SPEC.md) for supported operations and [Demio's API documentation](https://api-docs.demio.com/) for provider details.

## Triggers

Select an event and session using IDs from **List Events** and **Get Event**.
**Webinar Session Completion** checks session status every 30 minutes until
it finishes, independently of the participant report. **Webinar Session
Activity** checks the [Demio session report](https://help.demio.com/en/articles/13676999-how-can-i-retrieve-participants-from-a-session-in-demio-using-the-api)
every 30 minutes for newly reported registrants, attendance and no-shows.
Select the event and session in each group you enable. Attendance and
no-shows are reported only after Demio marks the session finished. Neither
group sends real-time join notifications or replays data present on its first
successful check.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
