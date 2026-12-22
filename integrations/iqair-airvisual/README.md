# <img src="logo.svg" height="20"> IQAir AirVisual

Read outdoor air quality and weather by city, coordinates, or monitoring station. Browse supported locations, compare city AQI rankings, and retrieve pollutant concentrations, forecasts, daily forecasts, and recent history when included in your IQAir API plan.

Concentration units are supplied by the provider and can vary by pollutant. Coordinate lookup requires both latitude and longitude; omitting them uses the API request server's IP location. Station observations require a Startup or Enterprise API plan. This integration uses the outdoor AirVisual v2 API.

Enable `city_aqi_published` with a country, state, and city from List Locations to receive new city AQI readings. The output includes the UTC observation time, coordinates, US and China AQI, and the main pollutants when available. The location and observation time identify the reading. The trigger checks the [AirVisual city API](https://api-docs.iqair.com/) every 30 minutes and does not backfill replaced readings.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
