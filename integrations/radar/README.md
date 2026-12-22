# <img src="logo.svg" height="20"> Radar

Track user locations and manage geofences, trips, and location events. Create circle, polygon, or isochrone geofences; list and inspect users; create, update, list, inspect, and delete trips; perform forward, reverse, and IP geocoding; search nearby places and geofences; calculate routing distances, directions, and distance matrices; and validate postal addresses. Address validation is available for US and Canada addresses for enterprise customers. Authenticate with a Radar secret API key; the key determines the test or live environment.

## Events

The `geofence_event` and `trip_event` triggers use a Radar webhook that you add under Integrations → Webhooks, one per environment. Setup asks for its security token and the API key of the connection. Radar signs only the event ID, so keep the receive URL private. Run the setup again if you replace the API key. Radar does not retry failed deliveries unless enabled for your project.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
