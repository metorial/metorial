# <img src="logo.png" height="20"> Planyo Online Booking

Create, modify, confirm, cancel, and delete reservations for bookable resources. Search reservations by dates or customer details, discover available resources with rental prices, check booking constraints, and view resource usage. Record and list payments, manage customers and their custom properties, create and list discount vouchers, and retrieve site information.

## Search tools

- `search_resources`: find available resources for a period and quantity, with pricing and custom property filters.
- `search_reservations`: find existing bookings by customer details, reservation ID, or resource name without choosing a date range.

For `reservation_action` with action `Verify`, supply `verificationCode`. A custom reservation price cannot be combined with a voucher code.

## Reservation events

Enable Reservation Confirmed, Reservation Cancelled, or Reservation Modified
with an API key that can read the [reservation action log](https://www.planyo.com/api.php?topic=get_reservation_actions).
Events are checked about every 15 minutes. See [event details](docs/SPEC.md#reservation-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
