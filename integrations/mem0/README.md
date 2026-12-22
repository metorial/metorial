# <img src="logo.png" height="20"> Mem 0

Store, retrieve, search, update, and delete persistent memories for AI applications across users, agents, apps, and sessions. Extract facts from conversations or store messages directly. Browse and search memories with entity and metadata filters, inspect change history, manage entities, and track asynchronous processing. Memory operations use the project associated with your API key. Call `get_current_user` to inspect the connected identity and `get_event` to track queued operations.

## Events

Enable `operation_failed` on the API key connection for the project you want to monitor. Failures are checked every 15 minutes; large histories may take several polls to scan. See the [event specification](docs/SPEC.md#events) for output and replay limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
