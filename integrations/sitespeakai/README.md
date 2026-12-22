# <img src="logo.png" height="20"> SiteSpeakAI

Query custom-trained AI chatbots and inspect their settings, conversations, and training data. Send questions and receive AI-generated answers with source citations. Review conversation history, captured leads, suggested messages, training sources, and date-range analytics. Create or update, retrieve, and delete custom question-answer pairs to improve chatbot responses. List chatbots to discover their IDs, and retrieve the connected account's details.

## API documentation

See the [SiteSpeakAI API reference](https://sitespeak.ai/docs/api-reference/introduction) for API token setup, endpoint details, and availability. Analytics includes current and previous-period conversation metrics, feedback, leads, popular content, and question insights. Lead totals may be unavailable when the token's user lacks contact permissions.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

The Lead Captured trigger checks every chatbot in the account for new leads every 15 minutes. No setup is needed. Leads that already exist when the trigger is enabled are not reported, and only the first 100 chatbots are checked.
