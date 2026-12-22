# eTermin Integration Specification

## Overview

eTermin is a cloud-based online appointment scheduling platform that allows businesses to offer 24/7 booking via their website, Google search, and social media. It supports calendar synchronization with platforms like Google, Outlook, and iCloud, helping organizations keep appointments organized and up to date. The platform includes customizable service and personnel management, as well as basic customer management tools to streamline interactions.

## Authentication

eTermin uses HMAC-based API key authentication. The standard API URL is `https://www.etermin.net/api/{resource}`. In every request you must carry with it an API key, a signature, and a randomly generated salt string.

**Credentials required:**

- In the eTermin dashboard sidebar, click on the "API" option. On the page that appears, copy the **Public API Key** and **Private API Key** displayed.

**How to authenticate each request:**

Every API request must include three HTTP headers:

| Header      | Description                                                                      |
| ----------- | -------------------------------------------------------------------------------- |
| `publickey` | Your Public API Key from the eTermin dashboard.                                  |
| `salt`      | A randomly generated string (e.g., a GUID or random number), unique per request. |
| `signature` | An HMAC-SHA256 hash of the salt using the Private API Key, then Base64-encoded.  |

**Signature generation process:**

1. Generate a random salt string.
2. Compute an HMAC-SHA256 hash of the salt using the Private API Key as the secret key.
3. Base64-encode the resulting hash.
4. Include the `publickey`, `salt`, and `signature` as HTTP headers in every request.

## Features

### Appointment Management

Create, read, update, and delete appointments in your eTermin account. Appointments include details such as start/end times, booker contact information, selected services, calendar assignment, notes, and custom fields.

### Contact Management

Almost every object in eTermin, including contacts, can be manipulated using the API. You can create, retrieve, update, and delete contacts. Contact data includes fields such as name, email, phone, address, birthday, and customer number.

### Calendar Management

List calendars within the eTermin account. List, create, and delete calendar absences to control booking availability. You can list all available calendars and then look up available time slots on a certain date in different calendars.

### Available Time Slots

Query available time slots for a specific calendar and date. This allows external systems to present booking availability to users before creating an appointment.

### Working Times

Retrieve working time configurations for specific calendars, defining when resources are available for bookings.

### Services

Manage the bookable services offered by the business. Services can be booked online in just a few steps: determine the service, define the date and time, make a binding appointment.

### Voucher Management

Create new vouchers with configurable properties including voucher ID/code, monetary value, currency, usage contingent (number of allowed uses), and expiration date. Vouchers can be used for discounts, gift certificates, or appointment packages.

### Company Information

Retrieve company account information associated with the eTermin account.

### Single Sign-On (SSO)

eTermin has the Single Sign On function for making login easier and more secure for employees who access the eTermin account. Contacts and tokens can also be created and managed via API.

- The SSO function is only available for eTermin Enterprise customers.

## Provider Events

Enable Appointment Events with the same Public and Private API Keys used for
appointment tools. No Web Push setup is required. Polling calls
`GET /api/appointmentsync` every 15 minutes. The first call uses `synctoken=1`
to establish a baseline without replay; subsequent calls use the response
`SyncToken` header. The checkpoint remains unchanged if a response is
malformed or too large. Polls are limited to one response of at most 16 MiB
and dispatch at most 10,000 source rows per poll; the API does not document a
page-size control for this batch.

### Appointment Events

The sync API returns the following `SyncStatus` values:

- **I** — `appointment.created`, when the feed reports an insert.
- **U** — `appointment.modified`, when the feed reports an update. eTermin
  notes that this can be the first report of an appointment.
- **D** — `appointment.deleted`, when the feed reports a removal.

Events return the appointment, calendar, and service IDs and provider UTC time
strings. Customer contact data and meeting passwords are omitted. An event ID
combines the input sync cursor, appointment identity, operation, and sync key
when supplied, for stable retries from the same cursor.

Example output:

```json
{
  "appointmentId": 18341775,
  "appointmentUid": "D0F61844-C056-4443-A628-F85F7F2F235D",
  "calendarId": 2342332,
  "serviceIds": ["42983", "45345"],
  "startDateTimeUTC": "2017-03-20T11:00:00",
  "endDateTimeUTC": "2017-03-21T12:00:00",
  "bookingDateUTC": "2017-03-21T11:44:56.19"
}
```

See the [official API reference](https://api.swaggerhub.com/apis/etermin.net/eTermin-API/1.0.0).
The [Web Push guide](https://support.etermin.net/hc/de/articles/22997114721564-eTermin-connection-via-Webhook)
does not document an account identity that can be verified against an API connection.
