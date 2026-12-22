# <img src="logo.png" height="20"> Better Proposals

Create and edit business proposals, generate personal recipient links, and track proposal status. Use templates, create covers, manage client companies and document types, and create quotes. Retrieve account and brand settings, supported currencies, and custom merge tags. List tools support pagination.

Authenticate with a Better Proposals API token. API access requires a supported Premium or Enterprise plan after the trial. Generating recipient links counts as a send against your plan limit; it does not email the recipients.

See the [integration specification](docs/SPEC.md) and [official API documentation](https://betterproposals.io/resources/api/).

## Events

Checks every 15 minutes for newly signed and newly opened proposals. The first check only records a starting point. Each proposal is reported once per status, and at most 100 pages per status are read, so very large accounts may miss some.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
