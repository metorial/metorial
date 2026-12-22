# Whautomate integration

Whautomate provides an API for customer records, omnichannel messaging, segmentation, WhatsApp broadcasts, scheduling, services, staff, and locations.

## Authentication

Generate an API key in Integrations → REST API and use the API host shown in the same screen. The documented hosts are `api.whautomate.com` (Global) and `api.in.whautomate.com` (India); the corresponding HTTPS URLs are also accepted. Requests send the key in `x-api-key`.

## Tools

- Search, create, update, and delete clients and contacts; manage their tags and retrieve a tag by ID with `get_tag`.
- Send text, media, and channel-specific templates; retrieve and search message history. Every send requires a location discovered with `list_locations`. WhatsApp accepts a client, contact, or phone recipient; the other channels require a contact ID. WhatsApp text/media messages require an active 24-hour session. Media requires a MIME type.
- Create and inspect audience segments and WhatsApp broadcasts. Segments and broadcasts require an audience type and location. Inspect broadcast delivery statistics and logs.
- Discover appointment availability, search appointments, and book, reschedule, or cancel appointments. Date ranges for availability make one request per day and are limited to 31 days. Existing appointments supply their location for rescheduling/cancellation when it is omitted.
- Search and manage classes, list/add/cancel participants, and retrieve a client's class bookings. Cancellation uses a participant booking ID; client IDs are resolved only when exactly one booking matches.
- Manage services and service categories, inspect staff and availability, block staff time, and discover locations.

## Contact created event

Enable `contact_created` with the existing account API key and its Global or
India host. An account owner or admin creates the key in **Developers → REST API**.
No webhook or extra add-on is required. The trigger checks the account's
contact list across locations every 15 minutes. It finds records first
created after activation; edits do not count as new contacts. Newly imported
contacts may appear if they are returned by the contact list.

The output contains the contact ID, location ID, creation time, and any
available contact name, location name, channel, and phone number:

```json
{
  "contactId": "v2yXLlZMP2",
  "locationId": "Le6dWjQF9K",
  "createdAt": "2026-10-29T11:43:44.431Z",
  "name": "Olivia Tan",
  "locationName": "Serene Wellness Studio",
  "channel": "whatsapp",
  "phoneNumber": "6593104000"
}
```

The event ID is the contact ID within the connected account. Moving a contact
to another location does not create another event. Each poll reads up to five
pages (500 records), resumes unfinished scans, and advances its checkpoint only
after finishing the scan window. A 45-minute overlap is measured from the last
completed scan, so an outage does not move the lower boundary forward. There
is no replay of contacts created before activation.

The provider exposes offset pages rather than a snapshot. If the last seen
contact is no longer on the saved page, the scan restarts that window. Page
changes can delay catch-up or hide a contact from a scan, and contacts removed
before they are read can be missed. Deduplication history is bounded. Native
webhooks require the callback to return HTTP 200 on a provider probe before
the webhook can be saved; this trigger uses the read API instead.

## API coverage limits

Invoice APIs, account/profile identity APIs, and additional undocumented endpoints are not exposed. Invoice product functionality does not establish a public REST endpoint. Service request fields retain their existing contract because the official Services API page was unavailable during this refresh. No live account was used for verification.

## Official API references

- [REST API and authentication](https://help.whautomate.com/product-guides/whautomate-rest-api)
- [Clients](https://help.whautomate.com/product-guides/whautomate-rest-api/clients), [contacts](https://help.whautomate.com/product-guides/whautomate-rest-api/contacts), [client tags](https://help.whautomate.com/product-guides/whautomate-rest-api/client-tags), [contact tags](https://help.whautomate.com/product-guides/whautomate-rest-api/contact-tags)
- [Messages](https://help.whautomate.com/product-guides/whautomate-rest-api/messages), [segments](https://help.whautomate.com/product-guides/whautomate-rest-api/segments), [broadcasts](https://help.whautomate.com/product-guides/whautomate-rest-api/broadcasts)
- [Appointments](https://help.whautomate.com/product-guides/whautomate-rest-api/appointments), [classes](https://help.whautomate.com/product-guides/whautomate-rest-api/classes), [staff](https://help.whautomate.com/product-guides/whautomate-rest-api/staffs), [service categories](https://help.whautomate.com/product-guides/whautomate-rest-api/service-categories), [locations](https://help.whautomate.com/product-guides/whautomate-rest-api/locations)
- [API error contract](https://help.whautomate.com/product-guides/whautomate-rest-api/whautomate-rest-api-error-messages)
- [API-key setup and permissions](https://help.whautomate.com/product-guides/integrations/rest-api)
- [Webhook lifecycle and delivery limits](https://help.whautomate.com/product-guides/whautomate-rest-api/webhooks)
