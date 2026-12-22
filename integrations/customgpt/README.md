# CustomGPT

Create and manage AI agents powered by your own content. Add URL or sitemap sources, sync existing sources, and browse, search, reindex, or update metadata for indexed documents. Send questions, manage conversations, inspect individual messages and citations, and submit feedback. Configure settings and restore persona versions. View account information and analytics, or download a conversation as CSV, JSON, Excel, or PDF.

Connect with a CustomGPT API key. Use `list_agents`, `list_conversations`, and `get_messages` to discover the IDs needed by subsequent tools. Source labeling and persona restoration require the relevant CustomGPT plan or feature access. File uploads are not exposed by this integration.

Enable callbacks for `conversation_started`, `message_sent`, or `lead_captured`
and select the agent to watch. These events are read from CustomGPT every 15
minutes and include agent and conversation IDs. Lead capture must be configured
for lead events. See the [event examples, API references, and limits](docs/SPEC.md#triggers).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
