# NASA integration

This integration reads public astronomy, Earth science, media, technology, and orbital data. It has no write operations or push subscriptions. These public science services do not expose a suitable current-user identity endpoint.

## Authentication

Use a NASA developer key from [api.nasa.gov](https://api.nasa.gov/). Requests through that gateway send the key as `api_key`; `DEMO_KEY` is supported for limited exploration. NASA documents a default 1,000 requests per hour per key. `DEMO_KEY` has lower per-IP limits: 30 per hour and 50 per day. The Image and Video Library, EONET, Exoplanet Archive, JPL SSD, and community TLE services do not receive this key. No OAuth scopes, refresh tokens, or resource IDs are required.

## Tools and sources

| Tools | API contract |
| --- | --- |
| `get_apod_entries`, legacy `get_apod` | [NASA API catalog](https://github.com/nasa/api-docs/blob/gh-pages/assets/json/apis.json) and [APOD WordPress guide](https://api.nasa.gov/assets/files/apod/APOD-APIs-and-RSS-info.pdf). The tool's existing date, range, and random inputs are retained; random count is at most 25. |
| `search_asteroids` | [NeoWs](https://api.nasa.gov/#NeoWS): feed, SPK-ID lookup, and paginated browse. Feed date intervals are at most seven days. |
| `get_mars_rover_photos`, `get_mars_rover_manifest` | [Original Mars API documentation](https://github.com/corincerami/mars-photo-api): sol/date and camera photo filters, mission manifests. |
| `get_epic_images` | [EPIC API](https://epic.gsfc.nasa.gov/about/api): natural/enhanced image metadata, available dates, and documented archive image paths. |
| `get_natural_events`, `get_natural_event_catalog` | [EONET v3](https://eonet.gsfc.nasa.gov/docs/v3): event filters and discovery of category/source identifiers. `status=all` includes open and closed events. |
| `get_space_weather` | [DONKI in the NASA catalog](https://github.com/nasa/api-docs/blob/gh-pages/assets/json/apis.json): event and notification date queries. Notifications cover at most 30 days. |
| `get_earth_imagery` | [Legacy Earth API](https://github.com/nasa/earth-imagery-api): location/date asset metadata and downloadable image URLs when available. |
| `search_nasa_media`, `get_nasa_media_assets`, `get_nasa_media_metadata` | [Image and Video Library API](https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf): search, pagination links, asset files, metadata JSON, and video captions. |
| `search_tle` | [Community TLE service](https://tle.ivanstanojevic.me/), linked by the NASA catalog: name search, NORAD lookup, and page/page-size pagination. This service is operated independently of NASA. |
| `get_techport_project` | [TechPort](https://techport.nasa.gov/help/articles/api): project details and lists of updated project identifiers, requested as JSON. |
| `query_exoplanets` | [Exoplanet Archive TAP](https://exoplanetarchive.ipac.caltech.edu/docs/TAP/usingTAP.html): synchronous SELECT queries returned as JSON. `ps` is Planetary Systems; `pscomppars` contains composite parameters. |
| `query_close_approaches`, legacy `get_close_approaches` | [JPL CAD](https://ssd-api.jpl.nasa.gov/doc/cad.html): object/body/date/distance filtering. The current tool preserves null measurements and offers optional diameters, names, sorting, limits, and record offsets. |
| `get_fireballs` | [JPL fireball API](https://ssd-api.jpl.nasa.gov/doc/fireball.html): event filters. Public `minEnergy` is in joules and is converted to the provider's `energy-min` units of 10^10 joules. |
| `lookup_small_body` | [JPL SBDB](https://ssd-api.jpl.nasa.gov/doc/sbdb.html): exactly one of designation, SPK-ID, or search name. Requests physical parameters and discovery data; preserves the full parameter array and response. |

## Triggers

Enable the matching trigger on a NASA connection. No resource selection or
webhook is needed. All three groups read public feeds and do not send the
connection's API key or count against its `api.nasa.gov` gateway quota.
APOD and DONKI each make about 24 requests per day, excluding retries.

| Group / trigger | Source and delivery |
|---|---|
| `apod_entries` / `astronomy_picture_published` | [APOD WordPress list API](https://api.nasa.gov/assets/files/apod/APOD-APIs-and-RSS-info.pdf), checked hourly for today and the prior three UTC calendar days using `date_from` and `date_to` in `YYMMDD` format. Uses the APOD date as the event ID, reports recent entries on the first check, and does not replay edits. `imageUrl` is only included when NASA provides a direct image URL. |
| `natural_events` / `natural_event_detected` | [EONET v3](https://eonet.gsfc.nasa.gov/docs/v3), open events with activity in the last 30 days, checked every 15 minutes. Uses the EONET event ID; the first check only records a baseline. An ID is remembered up to 30 days after its last sighting, subject to a 4,000-ID checkpoint. Edits and closures are not events, and events not listed during a check can be missed. |
| `space_weather_notifications` / `space_weather_notification_published` | [Public CCMC DONKI notifications](https://ccmc.gsfc.nasa.gov/DONKI-API/v3/api-docs), at `/DONKI-API/get/notifications` following the [CCMC migration](https://ccmc.gsfc.nasa.gov/news/major-updates/). Checks today and the prior three UTC calendar days hourly. Reports recent notifications on the first check and uses NASA's message ID. Includes `linkedEvents` when supplied as a valid array; malformed or stringified links are omitted without discarding the notification. DONKI is experimental research information, not an official emergency warning feed. |

APOD and DONKI publications outside the queried dates are not backfilled.
Example event outputs (in the same order as above):

```json
[
  {
    "date": "2026-09-11",
    "postId": 1308668,
    "title": "M83: The Southern Pinwheel",
    "mediaType": "image",
    "explanation": "Detailed Explanation",
    "articleUrl": "https://science.nasa.gov/image-article/apod-2026-september-11-m83-the-southern-pinwheel/"
  },
  {
    "eventId": "EONET_24705",
    "title": "Wildfire in Indonesia 1032300",
    "eventUrl": "https://eonet.gsfc.nasa.gov/api/v3/events/EONET_24705",
    "categoryIds": ["wildfires"],
    "sources": [{"id": "GDACS", "url": "https://www.gdacs.org/report.aspx?eventtype=WF&eventid=1032300"}],
    "geometry": [{"date": "2026-09-09T19:00:00Z", "type": "Point", "coordinates": [110.3769, -2.7657]}]
  },
  {
    "messageId": "20260819-7D-001",
    "messageType": "Report",
    "issuedAt": "2026-08-19T20:12Z",
    "messageUrl": "https://ccmc.gsfc.nasa.gov/DONKI/view/Alert/48156/1",
    "messageBody": "Weekly Space Weather Summary Report"
  }
]
```

## Provider changes and compatibility

NASA's [official portal notice](https://github.com/nasa/api-docs/blob/gh-pages/assets/html/header.html) marks the Earth API archived and replaced with Earthdata GIBS, and marks the Mars Rover API archived. The Earth API repository was archived on July 7, 2025. The original Mars API repository was archived on October 8, 2025 and states that the API is retired. Existing tool keys, input schemas, and historical response handling remain available; historical endpoint availability is not guaranteed. The integration does not substitute a different dataset or fabricate missing images. Use `search_nasa_media` for current general NASA media discovery, or consult [Earthdata GIBS](https://www.earthdata.nasa.gov/data/tools/gibs) for current Earth imagery services.

The NASA catalog documents APOD's migration on September 10, 2026 and legacy endpoint retirement on December 1, 2026. `get_apod_entries` uses the current science.nasa.gov endpoint. NASA's [current field definitions](https://api.nasa.gov/assets/files/apod/APOD-APIs-and-RSS-info.pdf) specify that `url` equals the article permalink and `hdurl` is the full-size featured image when available. The replacement exposes `articleUrl` separately, supplies optional `mediaUrl` only from the actual `hdurl` for image entries, and preserves the complete response in `raw`. Valid video/iframe entries remain present with their article permalink and provider metadata; no video media URL is invented or inferred. Image entries without `hdurl` remain valid with no `mediaUrl`. Available image media is downloadable.

Legacy `get_apod` is deprecated in favor of `get_apod_entries`; its original handler, media-URL schema, and legacy client request remain intact. NASA now forwards that legacy endpoint to its changed response, so the old tool's `url` can carry the provider's article URL instead of media; callers should migrate to the replacement. `thumbs` remains in the legacy contract, but NASA currently disables video thumbnails. No legacy endpoint is disabled before NASA's documented retirement date.

`get_close_approaches` retains its historical string-only table contract and handler and is deprecated in favor of `query_close_approaches`. JPL documents null cells for unavailable scientific measurements; the replacement explicitly represents those nulls without changing column alignment or inventing values. The old tool can fail output validation for such rows. The replacement preserves the complete response and the provider's signature/version.

Other existing tools retain their public fields. Except for the deprecated tools and NeoWs, they expose the complete provider response through an additive optional `raw` field. NeoWs retains the original scientific summaries and adds numeric pagination metadata; gateway response links are omitted because they can echo the API key. Image/media retrieval tools provide downloadable files and retain the original URLs and metadata. No expiry is invented for stable public file URLs. Legacy Earth imagery downloads use the authenticated NASA image endpoint with the same requested date and coordinates as the metadata request, rather than an unversioned signed Earth Engine image URL.
