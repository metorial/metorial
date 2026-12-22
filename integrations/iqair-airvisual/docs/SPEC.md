# IQAir AirVisual Specification

## Authentication

Create an API key in the [IQAir dashboard](https://dashboard.iqair.com/). The integration sends it as the `key` query parameter over HTTPS. No account identifier or OAuth setup is required.

## Tools

- `list_locations` browses countries, states, cities, and stations. Supply each parent location before requesting its children.
- `get_city_air_quality` reads a city selected from that directory.
- `get_nearest_air_quality` finds the nearest city using paired GPS coordinates, or the API request server's IP location when both coordinates are omitted.
- `get_station_air_quality` reads a named station using station, city, state, and country together, or finds the nearest station using paired coordinates or server IP location. Named and coordinate lookups are separate modes.
- `get_city_ranking` compares global city AQI values where supported by the connected API plan.

Observation tools preserve the existing current AQI, pollutant, location, weather, forecast, and history outputs. They additionally expose provider concentration units, daily forecasts, and felt temperature when available. Station observations also expose forecast and history records. Missing current air quality or weather produces a clear availability error; retry later or choose another location.

## Availability

Community supports current city AQI and weather. Startup adds station observations and pollutant concentrations. Enterprise adds daily and detailed forecasts and recent history. Forecast and history records are returned from the observation response; the tools do not query arbitrary historical date ranges. Data availability depends on the plan and reporting location.

The five tools cover the public outdoor v2 data routes. There is no documented current-user endpoint or webhook subscription. Device-specific API links use a separate access flow.

## Events

Enable `city_aqi_published` with a `country`, `state`, and `city` from List
Locations. The `city_pollution` source uses the existing API key to read
[`GET /v2/city`](https://api-docs.iqair.com/) every 30 minutes. City AQI is
available on the Community plan; no station key or Enterprise history is
required.

Example `city.aqi_published` output: `{"city":"Eilat","state":"South District","country":"Israel","observedAt":"2017-02-01T01:15:00.000Z","latitude":29.531814,"longitude":34.939443,"aqiUs":18,"aqiChina":20,"mainPollutantUs":"p1","mainPollutantChina":"p1"}`.

The selected city, state, country, and normalized pollution timestamp form
the event ID. The first successful check is a baseline. Missing pollution
does not create an event, and corrections to the same timestamp are not
re-emitted. IQAir stations update at most hourly; replaced readings cannot be
backfilled through this trigger. Budget 48 API calls per day per city before
retries or other usage; Community allows 500 per day and 10,000 per month.
Polling was not verified against a live provider or callback environment.

## References

- [Official AirVisual API documentation](https://api-docs.iqair.com/)
- [IQAir API plans](https://www.iqair.com/air-quality-monitors/api)
- [Station-specific device links](https://www.iqair.com/support/knowledge-base/how-do-i-get-my-stations-data-through-api)
