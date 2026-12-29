# <img src="https://provider-logos.metorial-cdn.com/cal-logo.png" height="20"> Cal Com

Create, manage, and cancel bookings, including recurring and seated events. Define event types with custom durations, locations, and scheduling rules for individuals and teams. Manage availability schedules and query available time slots. Connect external calendars (Google, Outlook, Apple) for conflict checking. Handle team and organization management with role-based access control. Set up routing forms to direct bookings to appropriate team members. Connect conferencing apps (Zoom, Google Meet) and Stripe for paid bookings. Register webhooks for real-time notifications on booking lifecycle events, payments, meeting activity, recording readiness, no-show detection, and form submissions. Manage out-of-office entries and automated workflows for reminders and notifications.

## Connecting

For a self-hosted account, enter the HTTPS API base URL with your API key. Include any deployment path and omit the final `/v2`. Leave the URL blank for the hosted service at `https://api.cal.com`. OAuth uses the hosted service. The account check, tools and booking webhooks use the same server.

If an older connection asks you to confirm the API base URL, reconnect with your key and select the correct destination.

## Booking triggers

Enable booking callbacks with an API key or OAuth with `PROFILE_READ`,
`WEBHOOK_READ`, and `WEBHOOK_WRITE`. The connection automatically subscribes
to personal bookings organized by the connected user: created, rescheduled,
and cancelled. Team and organization subscriptions are not included.
When Cal.com identifies a specific seat, its `seatUid` distinguishes it from
other seats on the same booking.
See the [webhook reference](https://cal.com/help/webhooks) and
[output and delivery details](docs/SPEC.md#integration-triggers).

## Tools

### Create Booking

Create a new booking on Cal.com. Supports regular, recurring, and instant bookings depending on the event type. Provide the event type ID or slug+username combination, along with the start time and attendee details.

### Create Event Type

Create a new event type that defines what can be booked. Configure the title, duration, location, scheduling rules, and custom booking fields.

### Delete Event Type

Permanently delete an event type. Only the event type owner can perform this action. This cannot be undone.

### Get Available Slots

Query available booking time slots for a given event type within a date range. Slots can be looked up by event type ID, or by event type slug and username combination. Useful for finding open times before creating a booking.

### Get Booking

Retrieve detailed information about a specific booking by its UID. For recurring bookings, passing the recurring booking UID returns all recurrences.

### Get Busy Times

Retrieve busy time windows across all connected calendars for a date range. Useful for understanding availability conflicts before scheduling.

### Get Event Type

Retrieve a specific event type by ID, including booking URL, duration, locations, schedule, booking fields, and host details.

### Get Profile

Retrieve the authenticated user's profile information including name, email, time zone, and other account details.

### List Bookings

Retrieve a list of bookings for the authenticated user. Supports filtering by status, attendee email/name, event type, date range, and more. Returns booking details including attendees, event type, timing, and status.

### List Calendars

Retrieve all connected calendars for the authenticated user. Shows calendar connections used for conflict checking and booking destinations, including Google, Outlook, Apple, and ICS feeds.

### List Event Types

Retrieve all event types for the authenticated user. Returns event type details including title, slug, duration, locations, and scheduling configuration.

### Manage Booking

Perform lifecycle actions on an existing booking: cancel, reschedule, request a reschedule, confirm, decline, mark absence, reassign to another host, add guests, or update the booking location.

### Manage Out Of Office

List, create, update, or delete out-of-office entries for the authenticated Cal.com user.

### Manage Schedule

Create, update, delete, retrieve, or list availability schedules. Schedules define when a user can be booked. Each user can have multiple schedules with one set as default.

### Manage Slot Reservation

Reserve, retrieve, update, or delete a temporary slot reservation for a Cal.com event type before creating a booking.

### Update Event Type

Update an existing event type's configuration. Only the owner can update an event type. Any provided fields will be updated; omitted fields remain unchanged.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
