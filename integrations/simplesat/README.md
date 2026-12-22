# <img src="logo.jpeg" height="20"> Simplesat

Collect, manage, and analyze customer satisfaction feedback through CSAT, NPS, and CES surveys. Retrieve surveys, questions, and response data with date filtering. List and retrieve customers, and create or update them using email as the upsert key. Request event-based email surveys for customer interactions (e.g., purchases, ticket resolutions). Look up team members to associate feedback with agents. Integrates with helpdesks and CRMs to embed surveys in ticket emails and sync feedback data.

## Events

Enable `response_received` and/or `response_updated` on a connection with
**Responses Read**. The triggers [search responses](https://help.simplesat.io/en/articles/3457141-api-webhooks)
every 15 minutes; they do not replay history before activation or intermediate
edits between polls. Each event includes the response and survey IDs,
timestamps, and answers, for example
`{"responseId":42,"surveyId":7,"surveyName":"Support","created":"2026-12-21T18:00:00Z","modified":"2026-12-21T18:00:00Z","answers":[]}`.
The response ID identifies a new submission; updates also use its modification time.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
