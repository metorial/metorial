# GoSquared Integration Specification

## Overview

GoSquared is a web analytics and customer engagement platform that provides real-time website analytics, a People CRM for tracking and segmenting users, live chat (called GoSquared Assistant), and ecommerce tracking. It offers APIs for sending tracking data into the platform and retrieving both real-time and historical analytics data.

## Authentication

GoSquared uses API key-based authentication. Most API operations require an API key and project token:

- **API Key** (`api_key`): A key associated with your user account. Generated from Settings > Your Account > API Access in the GoSquared dashboard. API Keys are associated to Users, not to projects.
- **Site Token** (`site_token`): The project token identifying the specific GoSquared project you are working with. Found under Settings > Current Project > General. It should look something like `GSN-123456-A`.

Both parameters are passed as query parameters on API requests (e.g., `?api_key=YOUR_KEY&site_token=YOUR_TOKEN`).

The project token is optional when creating a connection. `list_sites` discovers owned and shared projects using only the API key; `get_token_info` returns the key's granted scopes. Set a project token in the connection settings before using project-specific operations. Project operations fail with a clear setup message if no token is configured.

### API Key Scopes

When creating an API key, you assign scopes that control which parts of the API the key can access:

- `read_ecommerce` – Read historical Ecommerce data from the Ecommerce API. Powers the Ecommerce dashboard.
- `read_account` – Read account related data from the Account API.
- `write_account` – Write to the Account API, such as creating new sites or adding new shared users.
- `write_tracking` – Write to the Tracking API. This enables event tracking and much more from any application.

Additional read scopes exist for `read_now` (real-time data) and `read_trends` (historical data), corresponding to the Now and Trends APIs respectively.

## Features

### Real-Time Analytics (Now API)

The Now API provides real-time concurrent information about your sites and apps, such as the number of concurrent visitors online, the most popular pages right now, the most influential traffic sources, and much more. Data dimensions include browsers, campaigns, countries, engagement, geo-location, languages, organisations, platforms, sources, pages, and visitor details.

### Historical Analytics (Trends API)

The Trends API provides historical analytics information for any given period in a project's history. The data for the current period updates in real-time, so the figures are always fresh and up-to-date. You can retrieve aggregate data broken down by browser, campaign (name/source/medium/content/term), country, event, language, organisation, OS, page, path, screen dimensions, and traffic sources. Date range filtering is supported via `from` and `to` parameters.

### User Tracking and Identification (Tracking API)

The Tracking API allows you to track your users on any platform or device. Key capabilities include:

- **Identify**: Associate users with profile data (name, email, phone, company info, and custom properties).
- **Events**: GoSquared events are a versatile way of tracking anything that is happening on your site or app. User actions, application errors, state transitions, and activity of all kinds can be tracked as an event.
- **Pageviews**: Track page visits server-side.
- **Transactions**: Track ecommerce transactions with revenue, quantity, and item details.
- Each GoSquared project can track up to 1000 custom events. Above this limit, events with new names will be ignored.

### People CRM (People API)

The People API provides the data for People and powers its searching and grouping functionality. You can use the People API to access all of the Smart Groups you have configured or create your own filters and queries using the power of People's search. Features include:

- The `/people` endpoint gives you access to all of your tracked users. You can filter and search through them as well as access them individually via their ID.
- Retrieve all the information and data about a specific user, including their full timeline of activity, as well as all the properties stored against that user.
- `get_person_activity` retrieves the activity feed with event-name search, event-type selection, date range, sorting, and `offset,count` pagination (up to 250 results per request).
- Create and retrieve Smart Groups.
- Retrieve tracked devices, event types, and custom property types.

### Live Chat (Chat API)

You can use the Chat API to take control of the GoSquared Assistant as well as retrieve chat data for reporting purposes. Message a website visitor as an agent. Also gives the ability to send a message to an agent from an identified client. Leave a note from an agent on a client conversation. You can also retrieve active and archived chat conversations, list messages within a conversation, and archive/un-archive chats.

### Account Management (Account API)

The integration lists owned and shared sites using the Account API's flat presentation. The provider also offers other account-management endpoints; they are not exposed as tools in this integration.

## Events

Set the project token on the connection and use a key with read access to the
project's People API. Enable callbacks for the selected Smart Group (`groupId`,
from `list_smart_groups`).
These sources require durable polling state and poll every 15 minutes.
- `smart_group_entered` and `smart_group_exited` compare complete
  [Smart Group membership reads](https://www.gosquared.com/docs/people/smartgroups/)
  against the preceding snapshot. The first read establishes the baseline.
  An exit first seen in a multi-page scan is emitted only if the next complete
  read also finds the person missing. Changes between two polls may be missed,
  and `observedAt` is the poll time, not the time of the underlying provider
  action. IDs identify the project, group, person, change direction, and
  snapshot transition.

Example `smart_group_entered` output:

```json
{
  "siteToken": "GSN-663002-A",
  "groupId": "new-user",
  "personId": "46328",
  "change": "entered",
  "observedAt": "2026-12-21T14:00:00.000Z"
}
```

Each poll reads at most eight pages of 250 records. Incomplete or inconsistent
reads fail without changing the saved checkpoint. The
[GoSquared webhook API](https://www.gosquared.com/docs/account/webhooks/) and
[delivery examples](https://www.gosquared.com/support/articles/1996494-webhooks)
do not document a signing or delivery authentication method. Traffic spike/dip
and other webhook-only notifications are not exposed; analytics snapshots
cannot reconstruct those notifications.
