# Melo

Melo provides French property listings, saved searches, location data, and market indicators. Its official documentation now redirects to [Stream Estate](https://docs.stream.estate/).

## Authentication and environments

Requests use an API key in the `X-API-KEY` header. Create a key on the API Keys page in your account console; no OAuth token refresh is required.

The `environment` setting accepts:

- `production` (the existing default): `https://api.notif.immo`.
- `sandbox`: `https://preprod-api.notif.immo`.
- `stream_estate`: the currently documented production host, `https://api.stream.estate`.

The current documentation does not establish the status of the legacy hosts or sandbox. Existing connections retain their selected host.

## Capabilities

| Tools | Provider route | Purpose |
| --- | --- | --- |
| `search_properties` | `GET /documents/properties` | Search listings with location, price, size, publisher, energy category, and creation/update date filters. |
| `get_property` | `GET /documents/properties/{id}` | Read a property and its adverts. |
| `find_similar_properties` | `GET /documents/properties/{id}/similar-properties` | Find comparable properties. |
| `list_saved_searches`, `create_saved_search` | `GET`, `POST /searches` | Discover or create saved searches. |
| `get_saved_search`, `update_saved_search`, `delete_saved_search` | `GET`, `PUT`, `DELETE /searches/{id}` | Inspect or manage a saved search. |
| `price_per_meter_evolution` | `GET /indicators/price_per_meter` | Read average, median, range, and historical prices per square meter. |
| `points_of_interest` | `GET /indicators/points_of_interest` | Find nearby facilities. |
| `location_autocomplete` | `GET /public/location-autocomplete` | Resolve location names to city or department IRIs. |
| `list_cities` | `GET /cities` | Discover city and department IRIs by name, ZIP code, or INSEE code. |

Department IRIs use provider IDs, which differ from administrative department codes. Resolve them with location discovery tools.

Saved searches can configure notification destinations using `endpointRecipient`, `eventEndpoint`, `notificationRecipient`, `notificationEnabled`, and `subscribedEvents`. These tools manage provider search settings; they do not register event triggers.

## Triggers

Enable `property_created` or `property_updated` and choose a French postal code and sale or rent. No saved search or webhook setup is required. Polling uses the existing API key and the [v1 properties collection](https://docs.stream.estate/api-reference/endpoint/properties/get_collection) on the connected host. The `stream_estate` environment is the documented v1 host.

The poll runs every 15 minutes and reads the preceding hour, including on activation, using separate creation and update filters. An observed update must be newer than the creation timestamp. This is a property snapshot: it does not report individual advert changes or each intermediate edit. Outages or indexing delays beyond an hour can miss activity. Windows above 300 results per filter or inconsistent pages fail instead of returning partial results. The endpoint's default visibility filters still apply.

The event ID is the dotted event type, property UUID, and UTC observation timestamp from the provider (`createdAt` or `updatedAt`). Overlapping scans reuse that ID. A `property.updated` event can return `{"propertyId":"bca51353-988f-46a1-b8ef-cb2853a49537","zipcode":"75017","transactionType":"sale","title":"Paris apartment","price":350000,"createdAt":"2026-12-20T08:30:00Z","updatedAt":"2026-12-21T08:30:00Z","eventTime":"2026-12-21T08:30:00.000Z"}`.

The [v1 webhook guide](https://docs.stream.estate/api-reference/endpoint/webhooks/send) documents HTTPS and source-IP restrictions, but no signed delivery protocol. [Stream Estate v2](https://next.docs.stream.estate/en/docs/migration) provides signed webhooks with a new host and incompatible API keys; it is not part of this connection setup.

## Compatibility limits

Existing tool keys, field types, enums, requiredness, and raw picture URLs are preserved. The existing string-array `expressions` format remains available; current documentation shows nested expression groups instead, so acceptance of the legacy format requires provider verification. Points-of-interest examples include null names and empty arrays for attributes, while the existing normalized tool contract requires a string name and object attributes. That schema discrepancy remains open.

## Official references

- [Authentication](https://docs.stream.estate/api-reference/authentication)
- [Properties](https://docs.stream.estate/api-reference/endpoint/properties/get_collection)
- [Searches](https://docs.stream.estate/api-reference/endpoint/searches/get_collection)
- [Locations](https://docs.stream.estate/api-reference/endpoint/indicators/locations)
- [Cities](https://docs.stream.estate/api-reference/endpoint/indicators/cities)
