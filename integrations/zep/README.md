# Zep

Manage persistent memory and knowledge graphs for AI agents. Discover users and identify the project connected by your API key. Create and manage users, conversation threads, and message history. Ingest text and serialized JSON into user or shared graphs, then retrieve context or search nodes, facts, and episodes. Configure graph ontology and user summary instructions, and select existing context templates when retrieving context.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

The Episode Processed and Batch Ingestion Completed triggers receive signed Zep Cloud webhooks. In the Zep Dashboard, add an endpoint for the project of the connected API key with the provided URL, subscribe to `episode.processed` and `ingest.batch.completed`, and enter the endpoint signing secret. Zep does not send a completion event for batches that end as failed.
