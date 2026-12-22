# <img src="logo.png" height="20"> Gatherup

Manage GatherUp business locations, customers, feedback requests, reviews, and
survey results. Discover business types and agency clients, import customer
batches, read feedback conversations, reply to feedback or eligible Google
reviews, and download embeddable review widget HTML.

Connect with a bearer token and Client ID. For global agency credentials, use
`list_agency_clients` to discover the optional client target. Individual-client
credentials do not need a target. See [API details](docs/SPEC.md).


## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

**Feedback Received** and **Online Review Received** check every 15 minutes for new first-party feedback and third-party reviews, scoped to the configured agent when set. The first check only records what already exists. The checks look back 3 days (feedback) and 14 days (reviews) by received date.
