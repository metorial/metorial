# Eventbrite integration

Connect with a personal OAuth token or the OAuth authorization-code flow. API requests use bearer authorization over HTTPS. Start with `get_user` to discover the current profile and organization IDs; organization-scoped tools accept an ID directly or use the optional default organization setting.

## Tools

- `get_user`: profile and paginated organization discovery.
- `get_event`, `list_events`, `create_event`, `update_event`: event details and organization event management.
- `publish_event`: publish or unpublish, subject to Eventbrite's event, ticket, payment, order, and payout requirements.
- `manage_event`: cancel or permanently delete an eligible event; a series parent operation affects its occurrences.
- `get_event_description`: full rendered HTML descriptions, including events whose event object contains only a summary.
- `manage_ticket_class`: list, retrieve, create, update, or delete ticket classes. A paid ticket price uses an ISO currency code and minor-unit amount, for example `USD,1000`. Tiered events require an inventory tier ID for ticket writes.
- `list_orders`, `get_order`: organization or event order lists and individual order details.
- `list_attendees`, `get_attendee`: attendee profile, ticket, order, and check-in information.
- `manage_venue`: retrieve, list, create, or update venues.
- `manage_organizer`: retrieve or create organizer profiles.
- `manage_discount`: list, retrieve, create, update, or delete discount codes. List requires a provider scope, or an event ID for the event scope. Fixed and percentage discounts are mutually exclusive. Discount activation dates are event-local datetimes.

List results expose continuation tokens. Pass the previous token into the next request while keeping filters unchanged. A continuation token takes precedence over a page number.

The integration does not expose global public event search, ticket purchasing, check-in mutations, webhooks, or structured-content editing.

## Triggers

Enable **Order Changed** (`order.changed`) by selecting one Eventbrite organization after connecting OAuth or a personal OAuth token. The authorized user needs access to [orders for that organization's events](https://www.eventbrite.com/platform/docs/order-lookup). The organization picker lists the user's organizations; `get_user` with `includeOrganizations=true` also exposes their IDs. The [webhook guide](https://www.eventbrite.com/platform/docs/webhooks) does not document request signatures or replay protection, so this trigger uses authenticated order reads.

Example output: `{"id":"389957889113:12345:2018-11-02T19:14:00.000Z","organizationId":"389957889113","orderId":"12345","eventId":"123456","createdAt":"2018-11-02T19:07:24Z","changedAt":"2018-11-02T19:14:00.000Z","status":"placed"}`.

The first successful poll establishes a baseline without historical events. The trigger reads up to 20 pages every 15 minutes. A longer scan resumes at the next page or continuation token with the original `changed_since` filter. Successfully read pages can produce events before a scan ends; the completed time checkpoint advances only after the final page. If a page fails, the next poll retries from the last saved position.

Successive scans overlap by five minutes and deduplicate by organization, order ID, and change timestamp. Eventbrite returns current order snapshots, not a ledger or a frozen view across pages. Intermediate edits, changes displaced during numbered pagination, and records arriving outside the overlap can be missed. Saved deduplication history is capped at 8,000 order revisions. Durable polling state is required.

## References

- [Eventbrite API reference](https://www.eventbrite.com/platform/new/api)
- [Eventbrite pagination](https://www.eventbrite.com/platform/docs/api-basics)
- [Official Python SDK](https://github.com/eventbrite/eventbrite-sdk-python)
- [Official Ruby organizer model](https://github.com/eventbrite/eventbrite-sdk-ruby/blob/master/lib/eventbrite_sdk/organizer.rb)
