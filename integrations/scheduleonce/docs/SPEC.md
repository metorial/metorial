# ScheduleOnce integration specification

ScheduleOnce is OnceHub's Classic booking-page scheduling product. This integration also reads OnceHub Booking Calendars through the shared v2 API.

## Authentication

Create an API key in Account Integrations > APIs & Webhooks. OnceHub displays the key once when it is generated. Requests send it in the `API-Key` header over HTTPS. The connection profile and `who_am_i` use `GET /test`, whose validation message identifies the account. The account email is returned when the provider includes it in that message; it is not a user ID.

## Available tools

- `list_bookings`: filter appointments by time, status, owner, Classic booking page or event type, or booking calendar.
- `get_booking`: retrieve meeting and guest details, cancellation information, relationship IDs, and optionally expanded related objects.
- `list_booking_calendars`, `list_booking_pages`, `list_event_types`, `list_users`, and `list_teams`: discover scheduling resources and their identifiers.
- `who_am_i`: validate the connected API key and identify the account.
- `cancel_booking`: cancel a booking with an optional reason and email preference.
- `get_available_time_slots`: find calendar availability and supported meeting locations in a UTC interval of at most 30 days.

## Response compatibility

Existing tool keys and output field types remain available. List `count` describes the number of returned records, because the provider does not return a total. `hasMore` and `nextCursor` expose pagination state. Pass `nextCursor` as `cursor` on the next request.

Classic booking-page `active` maps to the existing `published` boolean. User display names combine `first_name` and `last_name`. Booking resource references retain their IDs when expanded. The provider's single cancellation object is represented as a one-entry `cancelRescheduleInformation` array. Custom-field `value` stays text; structured values are JSON text and `valueData` retains the original value.

## Booking events

Enable Booking Events callbacks on a connected OnceHub Enterprise account. The account API key registers a dedicated HTTPS subscription to the seven booking families documented for Booking Pages: `booking.scheduled`, `booking.rescheduled`, `booking.canceled_then_rescheduled`, `booking.canceled_reschedule_requested`, `booking.canceled`, `booking.completed`, and `booking.no_show`. Trigger keys replace the dot with an underscore.

For example, `booking_scheduled` emits `{"notificationId":"EVNT-123","bookingId":"BKNG-456","occurredAt":"2026-07-06T14:00:00Z","status":"scheduled","bookingPageId":"BP-789","booking":{"object":"booking","id":"BKNG-456","status":"scheduled"}}`. The output retains the booking record and any available owner, booking page, or booking calendar ID. Deduplicate deliveries by `notificationId`, not `bookingId`.

The [provider signature](https://help.oncehub.com/developers/webhooks/webhook-signatures/) is verified with the subscription secret and a five-minute timestamp tolerance. A notification whose signed creation time is more than 23 hours old is rejected, even if its signature timestamp is fresh, so it cannot outlive the 24-hour deduplication window.

[OnceHub retries unsuccessful deliveries](https://help.oncehub.com/developers/webhooks/using-webhooks/) for approximately three days, then disables persistently failing subscriptions. Its official guides do not say whether retry signatures get a fresh timestamp. [Hookdeck reports](https://hookdeck.com/webhooks/platforms/guide-to-oncehub-webhooks-features-and-best-practices) that OnceHub preserves the original timestamp. If so, a retry more than five minutes after signing will be rejected; the full provider retry window is not guaranteed. The bookings API can help reconcile current booking state after an outage, but it does not expose a history of the seven notification types.

## Provider references

- [ScheduleOnce Booking Pages API](https://help.oncehub.com/scheduleonce/developers/api/)
- [OnceHub Booking Calendars API](https://help.oncehub.com/developers/api/)
- [Authentication](https://help.oncehub.com/developers/overview/authentication/)
- [Pagination](https://help.oncehub.com/developers/overview/pagination/)
- [Expanding responses](https://help.oncehub.com/developers/overview/expanding-responses/)
