# <img src="logo.jpg" height="20"> Productlane

Manage customer feedback, support conversations, companies, contacts, portal
projects and issues, upvotes, and changelogs. Submit portal feedback and read
workspace information and members.

## Authentication

Create an API key under Settings → Integrations → API. It starts with `pl_v2_`.
Productlane removed API v1 on 20 November 2026, so older keys no longer work:
connect again with a new key, and set up any webhook again with that key. See the
[API guide](https://productlane.com/docs/api/introduction/authentication) and the
[integration reference](docs/SPEC.md) for scopes and limitations.

## Events

The `thread_created` and `contact_created` triggers use a Productlane webhook that you add under Settings → Integrations → API → Webhooks, subscribed to `thread.*` and `contact.*`. Setup asks for the webhook signing secret and the API key of the connection. Run the setup again if you replace that key.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
