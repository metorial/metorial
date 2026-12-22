# <img src="logo.png" height="20"> Retently

Manage customer experience surveys including NPS, CSAT, CES, and 5-Star metrics. Create, update, and delete customers with custom properties and tags. Send transactional surveys via email or in-app channels with optional delivery delays. Retrieve and annotate survey responses with topics, sentiments, and tags. Access campaign reports, score trends, and delivery statistics. Manage survey suppression lists, unsubscribe or resubscribe customers, import historical feedback, and refresh customer snapshots on feedback and outbox records. Inspect account identity, survey credits, and template questions.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

**Survey Response Received** checks for new responses every 15 minutes. The first check only records what already exists. Responses are matched by creation date with a 24-hour look-back, so backdated imports are not reported.
