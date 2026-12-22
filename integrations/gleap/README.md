# <img src="logo.svg" height="20"> Gleap

Manage Gleap tickets, contacts, teammate replies, internal notes, help center collections and articles, engagement campaigns, teams, and AI support content. Discover project teammates before assigning tickets, retrieve the authenticated identity, and read full articles as editor content, HTML, or Markdown.

Connect using the API key from **Settings > Developer > API keys** and the
Project ID from **Settings > Project > General**. Select the project's data
region (`eu` by default or `us`). Existing connections without a region continue
to use the EU API.

Article searches with `helpCenterDomain` query the published help center and respect its language and audience settings. Password-protected help centers also require `password`.

API reference: [Gleap admin REST API](https://docs.gleap.ai/documentation/server/api-overview).

## Events

Enable `conversation_changed`, `message_created`, `workflow_changed`, or
`contact_updated` with a current [Conversations API key](https://docs.gleap.ai/en/articles/719-authentication)
on Team or higher. Gleap registers a [signed webhook](https://docs.gleap.ai/en/articles/722-webhooks-and-events)
automatically. Events carry a stable `eventId`, type, project ID, creation time,
sequence, and event data (for example, `type: "message.created"` and
`data.message.id: "msg_123"`). Retries may deliver the same event out of order;
no history is replayed, and typing updates are not included.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
