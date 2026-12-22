# Vapi

Build and manage voice AI assistants, calls, and multi-assistant squads. Configure reusable conversation tools, manage phone numbers and inbound SIP routing, upload text knowledge sources, schedule outbound campaigns, and retrieve call transcripts, analysis, and downloadable recordings or logs.

## Events

Enable `call_ended` with a private Vapi API key and the organization’s region. It checks [Vapi call records](https://docs.vapi.ai/api-reference/calls/list) about every 15 minutes without changing any server URLs. A typical output is `{ "callId": "call_123", "orgId": "org_123", "status": "ended", "endedReason": "customer-ended-call" }`. Event IDs are stable Vapi call IDs. See [coverage and limitations](docs/SPEC.md#call-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
