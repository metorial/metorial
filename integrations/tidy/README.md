# Tidy

Manage properties, book and schedule cleaning and maintenance jobs, and coordinate service professionals through the TIDY property management platform. Create and manage property addresses, request and schedule jobs with preferred time windows, assign and manage service pros, track booking availability, manage to-do lists for job tasks, handle guest reservations for short-term rentals, and report and resolve property issues.

Send natural-language property requests with `message_tidy`, or use the structured
tools for specific operations. Discover property IDs with `list_addresses` and
check available service times and prices with `check_booking_availability` before
booking. Job time inputs use the local date and time at the property on a
30-minute interval.

## Triggers

The **Job Status Changed** trigger checks jobs every 15 minutes and reports new jobs and status changes. Jobs present when the trigger was enabled are not reported until their status changes, and intermediate statuses between two checks are not seen. Very long job lists are read over several checks.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
