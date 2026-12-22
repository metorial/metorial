# ScheduleOnce

Retrieve bookings, booking calendars, Classic booking pages, event types, users, and teams. Filter bookings by status, time range, owner, or scheduling resource. Access guest information, form submissions, conferencing details, and cancellation or rescheduling information. Identify the connected OnceHub account, cancel a booking, and find available calendar time slots and meeting locations.

List results include the returned page count, whether more records are available, and a next cursor. Use the next cursor as the next request's `cursor`. Booking details preserve related resource IDs when expanded objects are requested.

## Booking events

Enable Booking Events callbacks on an API-key connection to register a signed webhook automatically. Subscribe to scheduled, rescheduled, canceled, canceled then rescheduled, canceled with rescheduling requested, completed, or no-show bookings. Results expose both the booking ID and the notification ID. See the [provider event reference](https://help.oncehub.com/scheduleonce/developers/api/#webhooks).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
