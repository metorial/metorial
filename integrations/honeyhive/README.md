# <img src="logo.png" height="20"> Honeyhive

Manage HoneyHive trace sessions and events, evaluation datasets and datapoints, prompt configurations, metrics, and experiment runs. Query traces, attach user feedback, and compare experiment results. Connect with a project-scoped data-plane API key. Legacy project-management and individual trace-delete tools report their provider limitations. See [the integration specification](docs/SPEC.md) for supported operations and migration details.

## Events

Enable `session_started` with a HoneyHive project ID and a data-plane key that grants `project.event.get`. See the [event specification](docs/SPEC.md#events) for delivery limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
