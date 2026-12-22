# SuperSaaS API specification

SuperSaaS provides online appointment scheduling for resource, service, and capacity calendars. Authentication uses the account name and the administrator API key from Account Info; requests use HTTPS with the documented account and api_key parameters. This integration does not use expiring OAuth tokens.

## Supported workflows

- Discover schedules, resources/services, user groups, configured fields, and custom form templates.
- List, retrieve, create, update, and delete users using internal IDs, usernames, or foreign keys suffixed with fk.
- List appointments by local date range, user, resource, or service; retrieve user agendas and recent changes.
- Retrieve, create, update, and delete appointments. An optional scheduleId avoids searching account schedules when reading, updating, or deleting a booking.
- Discover capacity calendar slots, including occupancy and waiting-list counts. Use a slotId to create a capacity booking, or a start time for a resource booking.
- Query availability for resource and capacity schedules, with appointment length and resource-name filters where supported. The full option includes capacity slots without remaining availability.
- Retrieve completed custom forms, and request attached form data on user lists, appointment lists, or individual appointment reads.
- List and retrieve promotion codes, duplicate a configured code, and delete a code while preserving discounts on existing bookings.

Appointment creation is not supported for service calendars. Capacity slot creation, update, and deletion are not exposed. The API key represents an account administrator; the documented API has no dedicated current-user or account-profile endpoint.

The range, agenda, changes, and availability APIs return JSON collections inside bookings or slots objects. Capacity trees are flattened to booking records while retaining slot IDs. User and booking creation may return an empty body and a Location header; the returned record includes the stable ID from that header. User updates use notfound=error to avoid implicitly creating missing users.

## Appointment events

Enable Appointment Changed (`appointment.changed`) and choose one `scheduleId`
from `list_schedules`. The account administrator API key reads the Recent
Changes API in 15-minute polls with bounded UTC windows. Activation does not
replay history. Each successful poll also rereads the previous completed
window (at most one hour) and remembers its emitted event IDs so a result
skipped by shifting offsets can be recovered without duplicates. Both reads
are bounded; partial scans do not advance the checkpoint. This is best
effort: a change skipped in both scans or no longer present in the provider's
results may be missed. Repeated changes to one appointment can collapse into
its latest snapshot, and a long outage can exceed the provider's retention.
The event ID combines the schedule ID, appointment ID, second-resolution
`updated_on` timestamp, and deletion flag.

The webhook API provides Basic or Bearer authentication but no signed payload
or replay timestamp. Its DELETE response also does not confirm removal.
This event uses the authenticated Recent Changes API instead.

Example output (appointment snapshot abbreviated):

```json
{
  "scheduleId": "123",
  "appointmentId": "456",
  "changedAt": "2026-12-21T11:30:00Z",
  "deleted": true,
  "appointment": { "id": 456, "updated_on": "2026-12-21 11:30:00", "deleted": true }
}
```

## Official references

- [Authentication](https://www.supersaas.com/info/dev/authentication)
- [User API](https://www.supersaas.com/info/dev/user_api)
- [Appointment and Slots API](https://www.supersaas.com/info/dev/appointment_api)
- [Information API](https://www.supersaas.com/info/dev/information_api)
- [Webhooks](https://www.supersaas.com/info/dev/webhooks)
- [Form API](https://www.supersaas.com/info/dev/form_api)
- [Promotion API](https://www.supersaas.com/info/dev/promotion_api)
