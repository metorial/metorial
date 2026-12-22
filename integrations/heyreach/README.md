# <img src="logo.png" height="20"> Heyreach

Manage LinkedIn outreach campaigns, leads, and messaging. Retrieve campaign details and performance analytics, add leads with personalization data to campaigns and lists, send direct messages, and monitor conversations. Control campaign status (pause/resume), stop outreach to individual campaign leads, remove leads from lists, and access LinkedIn sender account information.

## Events

Connect a workspace with AI Messages enabled, then enable **AI Draft Awaiting Review**. The integration checks the open review queue every 15 minutes. Drafts resolved between checks may not appear. See [events and limits](docs/SPEC.md#events).

`reply_received` and `connection_request_accepted` report lead replies and accepted connection requests across all campaigns. The webhooks are created and removed automatically.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
