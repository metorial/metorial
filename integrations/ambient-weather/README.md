# Ambient Weather

Retrieve the latest reported and historical readings from Ambient Weather personal weather stations. Discover connected devices, inspect available sensor readings, and retrieve historical data in 5 or 30 minute increments. Available sensors depend on the station model.

Connect with an API key and application key from your [AmbientWeather.net account settings](https://ambientweather.net/account). Start with List Devices to discover station MAC addresses. Get Current Weather returns a station's latest reported reading; inspect its timestamp to check freshness. Get Device Data returns up to 288 historical readings per request, newest first, with an optional end date for querying older data.

Enable `weather_reading_recorded` and select a MAC address from List Devices to receive new readings. The event includes the device MAC address, UTC observation time, and available sensor measurements; the device and time identify a reading. The trigger checks [REST history](https://github.com/ambient-weather/api-docs/blob/master/docs/rest-api.md#query-device-data) every 15 minutes. It does not replay pre-activation readings or recover readings more than 24 hours old.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
