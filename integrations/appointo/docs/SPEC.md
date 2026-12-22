# Appointo Integration Specification

## Overview

Appointo is an appointment booking and scheduling application primarily designed for Shopify stores. It allows businesses to create bookable services/products, manage appointments and bookings, handle group and multi-day bookings, and integrate with calendars (Google, Outlook), video conferencing (Zoom, Google Meet), and payment processing (Stripe).

## Authentication

Appointo uses **API key** authentication. API requests are authenticated using API keys; any request that doesn't include an API key will return an error.

You can generate an API key in the Appointo app under **Plans & Settings → API access**.

The API key must be passed as a header in every request:

```
APPOINTO-TOKEN: <your-api-key>
```

The base URL for all API requests is `https://app.appointo.me/api/`.

**Note:** API access is only available on paid plans, not on free plans.

For Zapier-specific integrations, a separate **Zapier token** can be generated from the Appointo dashboard under **Settings → Generate Zapier Token**.

## Features

### Product Management

Retrieve the list of products (services) configured in Appointo. Products represent the bookable services or items offered by the business.

### Booking Management

Create, fetch, reschedule, cancel, and update bookings.

- **Fetching bookings** supports filtering by status (`past` or `upcoming`), searching by product name, customer name, email, phone, or order name.
- **Fetching cancelled bookings** supports time-status filters and searching for cancellation follow-up.
- **Creating bookings** requires an appointment ID, timeslot, and customer details (name and email). Optionally specify quantity for group bookings.
- **Rescheduling** can target the entire booking or specific customers within a booking. An override option allows forceful rescheduling to a given timeslot.
- **Canceling** can target the entire booking or specific customers.
- **Updating** allows modifying buffer times (start and end) on a booking.
- Write operations (create, reschedule, cancel, update) are limited to 100 requests per day.

### Appointment Configuration

Manage appointment types and their availability settings.

- Retrieve appointment details, optionally filtered by product or a search term.
- **Check calendar availability** for a given appointment within a date range, with the option to filter by specific team members.
- **Update appointment configuration** including timezone, duration, interval, capacity, buffer times, reminders (email, SMS, WhatsApp), location settings, cancellation/rescheduling permissions and cutoff durations, date range restrictions, team member assignment rules, weekly availability slots with per-slot surge pricing and capacity overrides, and date-specific overrides. When updating date overrides, send the complete set of existing and new overrides to keep.

### Subscription Contracts

Retrieve recurring booking subscription contracts. Supports searching by product name, variant name, order number, or customer name.

## Events

Enable New Upcoming Booking (`booking.created`) with the regular paid-plan
API key. It checks the authenticated list of upcoming bookings every 15
minutes and starts without replaying pre-existing bookings. The event ID is
`shopId:bookingId`.

This is a best-effort snapshot observer. Each scan revisits up to 45 minutes
before the last checkpoint and remembers dispatched booking IDs from that
window. This can recover a booking skipped when an earlier row disappears
between offset pages, provided the booking remains visible on a later scan.
Bookings that are cancelled, already past, or missed throughout the overlap
may not be reported. The API does not specify stable offset ordering or a
creation-time filter; the checkpoint does not advance if the scan cannot
finish within 50 pages of 100 or sees duplicate rows. Reschedule and
cancellation triggers are not included. Appointo announced webhooks but its
public references do not specify how to verify deliveries.

Example output (booking snapshot abbreviated):

```json
{
  "bookingId": 969,
  "shopId": 135,
  "appointmentId": 299,
  "createdAt": "2023-07-18T16:33:17.565Z",
  "startsAt": "2023-07-20T00:00:00.000Z",
  "booking": {
    "id": 969,
    "shop_id": 135,
    "appointment_id": 299,
    "created_at": "2023-07-18T16:33:17.565Z"
  }
}
```

## API References

- [Products](https://api-docs.appointo.me/reference/api-reference/products)
- [Bookings](https://api-docs.appointo.me/reference/api-reference/bookings)
- [Appointments](https://api-docs.appointo.me/reference/api-reference/appointments)
- [Subscription contracts](https://api-docs.appointo.me/reference/api-reference/subscription-contracts)
