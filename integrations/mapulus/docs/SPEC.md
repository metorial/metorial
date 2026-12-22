# Mapulus API integration

## Authentication

Mapulus Studio uses an API key as a Bearer token. Create one in Profile > API Keys and grant the map/location permissions needed for your workflow. Keys can have an expiry date; replace an expired or revoked key by reconnecting.

Existing tools retain `https://api.mapulus.com/api/v1/maps` and `/locations`. The trigger uses `GET https://api.mapulus.com/v1/studio/maps` from the [official OpenAPI reference](https://developer.mapulus.com/v1/openapi.json).

## Tools

- `list_maps` and `get_map` discover maps and optionally expand their layers with `expand[]=layer`. Map titles are returned in the existing `name` field.
- `create_location`, `get_location`, `update_location`, and `delete_location` manage locations. Public latitude/longitude fields are translated to `lat`/`lon`. Custom attribute objects are translated to the API's named attribute array. Metadata-only updates first retrieve the existing layer and source location; this requires read access as well as update access.
- `find_locations` filters by map, layer, or external ID. A location ID retrieves the specific resource. The existing address and coordinate filter parameters are preserved, but the current reference does not document them.
- `search_nearby` requests nearest locations by driving, cycling, or walking, sorted by time or distance. An optional radius requires source coordinates and filters the returned candidates by direct geographic distance; it does not enumerate every location in the radius.
- `add_travel_boundary` updates the location's travel contour. The current reference documents positive travel time in minutes for driving, cycling, or walking. Unsupported modes or units produce a clear validation error.
- `lookup_territory` retains its existing endpoint and inputs for compatibility. Its `/maps/{id}/territory` endpoint is not described in the current reference, so its availability remains unverified.

Studio lists are paginated. Existing list tools return their first page. No identity endpoint is documented for Studio, so there is no current-user tool.

## Events

Enable `map_created` with a key from Mapulus Profile > API Keys that has map read access. The account's maps must fit on one API list page. `maps` polls every 15 minutes; the first successful poll establishes a baseline without replaying older maps. Each `map.created` event uses the map ID for deduplication and contains only creation metadata:

```json
{"mapId":"64892cc3-8876-46ce-98f0-623bfd8fb639","createdAt":"2026-12-01T00:05:00Z"}
```

The [Mapulus trigger guide](https://www.mapulus.com/support/connecting-zapier-to-mapulus) documents polling for new maps. The [map list reference](https://developer.mapulus.com/v1/openapi.json) documents page metadata but no page-selection parameter. Each poll requests the list once with no query parameters or layer expansion. It requires a complete first page and caps both the listing and the saved recent map IDs at 2,000; Mapulus's page capacity may be lower. A multi-page, incomplete, or inconsistent list produces an error without emitting events or advancing the saved checkpoint.

The poll overlaps the last successful poll by one hour to catch late visibility. It cannot recover maps deleted before observation or made visible after the overlap has passed. Polling is read-only and creates no provider resources to clean up.

## Sources

- [Official developer reference](https://developer.mapulus.com/v1/docs)
- [Official OpenAPI schema](https://developer.mapulus.com/v1/openapi.json)
- [API key setup](https://www.mapulus.com/support/connecting-zapier-to-mapulus)
- [Nearest-location query example](https://www.mapulus.com/support/finding-the-nearst-location-with-zapier-and-mapulus-api)

The separate Data API is outside this Studio-focused refresh. No live-provider verification has been performed.
