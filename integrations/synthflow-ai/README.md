# <img src="logo.jpeg" height="20"> Synthflow Ai

Create and manage AI voice agents for inbound, outbound, and widget conversations. Initiate outbound calls and retrieve call history, transcripts, and downloadable recordings. Manage knowledge bases and text, web, or PDF sources, browse voices and provisioned phone numbers, and attach custom actions to agents. Manage contacts and agency subaccounts, retrieve usage analytics, and execute simulation suites with session results.

## Events

Enable `call_ended` with a Synthflow API key for the workspace and region. No webhook changes are needed. It checks accessible agents and their [call records](https://docs.synthflow.ai/api-reference/platform-api/calls/list-calls) about every 15 minutes. A typical output is `{ "callId": "58bd0d3f-6982-4a6d-911e-1c11fbcc7dca", "agentId": "f7181a86-5713-4d47-bb87-123d8199a29e", "status": "failed", "startedAt": "2025-10-22T16:22:57.868Z" }`. Events deduplicate by call ID. See [coverage and limitations](docs/SPEC.md#call-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
