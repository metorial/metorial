# <img src="logo.png" height="20"> Clickmeeting

Create, manage, and delete virtual conference rooms (webinars and meetings) with configurable access types, registration, and advanced settings. Send email invitations to participants and generate auto-login URLs for direct room access. Manage attendee registrations, retrieve session history and attendee data, and generate PDF session reports. Create and manage access tokens for token-protected events. Upload, download, list, and delete files in the file library, and list, publish, unpublish, or delete session recordings across the account. Retrieve chat logs, manage contacts in the address book, and access utility data like timezones and phone gateways.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Events

`registration_created` polls the registrations of one selected room every 15 minutes. Select the room by ID. The first poll emits nothing. ClickMeeting has no documented webhooks. Cancellations and edits do not emit events.
