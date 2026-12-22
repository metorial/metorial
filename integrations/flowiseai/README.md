# <img src="logo.svg" height="20"> Flowise

Build and manage AI workflows in a Flowise instance. Send questions, Agentflow V2 form inputs, and human checkpoint feedback; manage chatflows, assistants, custom tools, and variables; inspect conversation history, feedback, leads, and ingestion history. Create and update document stores, index configured document sources, inspect chunks, and query or delete record-manager-tracked vectors.

Connect with your instance URL and an API key with permissions for the operations you need. Prediction calls return a complete response. Model execution and indexing require the relevant credentials and components to be configured in Flowise.

## Events

Select a chatflow to receive user-message and flow-reply notifications. Flowise
chat history is checked every 15 minutes using the connected API key; no webhook
setup or history replay at activation. See the [event details](docs/SPEC.md#chat-message-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
