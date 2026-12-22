# Ambient Weather API

The integration exposes three read-only tools using the REST API at
`https://rt.ambientweather.net/v1`.

| Tool | Request and behavior |
| --- | --- |
| List Devices | `GET /devices`; discover station MAC addresses, metadata, and latest readings. |
| Get Current Weather | Uses the same device list and selects a station by MAC address. Returns its latest reported readings unchanged. |
| Get Device Data | `GET /devices/{macAddress}`; returns historical readings unchanged, newest first. Optional `limit` is a number between 1 and 288; the provider default is 288. Optional `endDate` is a date string converted to epoch milliseconds. |

Both `apiKey` and `applicationKey` are required query parameters. Create them in
[account settings](https://ambientweather.net/account). There is no OAuth refresh
flow or additional connection configuration.

Historical data is stored in 5 or 30 minute increments and can lag the latest
reported reading by up to 10 minutes. Sensor fields vary by station. Requests
are limited to one per second per API key and three per second per application
key; HTTP failures, including rate limits, are surfaced as errors.

No account-profile REST endpoint is documented. The device list provides
discovery for the connected credentials.

## Events

Enable `weather_reading_recorded` and choose one `macAddress` from List Devices.
The `station_readings` group uses the connected API key and application key to
query `GET /devices/{macAddress}` every 15 minutes. It emits
`weather.reading_recorded` for newly available readings, keyed by uppercase MAC
address and normalized UTC observation timestamp.

Example output: `{"macAddress":"00:00:00:00:00:00","observedAt":"2018-01-08T18:35:00.000Z","measurements":{"tempf":66.9,"humidity":30}}`.

The trigger starts without historical replay and can pick up late readings
within the provider's 24-hour, 288-record REST window. It does not report
timestamp-less records or every reading from the realtime API. Measurement
fields depend on the station and include documented numeric air-quality, soil,
lightning, leak, relay, and battery sensor channels as well as weather readings.
They use the provider's fixed units. Unknown fields and private station
metadata such as street addresses are omitted. The provider can take up to 10
minutes to expose a new historical reading. No Socket.IO subscription is
opened. Polling was not verified against a live provider or callback environment.

## Official references

- [Provider-maintained REST API](https://github.com/ambient-weather/api-docs/blob/master/docs/rest-api.md)
- [Provider-maintained Socket.IO API](https://github.com/ambient-weather/api-docs/blob/master/docs/realtime-api.md)
- [Device fields and units](https://github.com/ambient-weather/api-docs/blob/master/docs/device-data.md)
