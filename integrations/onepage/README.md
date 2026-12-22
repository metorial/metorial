# <img src="logo.svg" height="20"> Onepage

Manage contacts, companies, deals, and sales activities in OnePageCRM. Create, update, search, and delete contacts with emails, phones, addresses, tags, statuses, and custom fields. Inspect and manage deals with amounts, pipeline stages, and pending, won, or lost statuses. Create, update, list, and permanently delete notes, and log calls and meetings against contacts. Manage the prioritized Action Stream and complete or reopen actions. Discover contact statuses and lead sources, and retrieve the authenticated user and their account permissions.

OnePageCRM uses a boolean `starred` flag. The legacy numeric `starValue` input is unsupported and returns guidance to use `starred`. Updating a contact's `address` replaces its address list with that single address. Update action fields separately from completing or reopening an action.

## Events

An account administrator can enable notifications for contacts, companies,
deals, actions, notes, calls, and meetings from the OnePageCRM Webhooks app.
Delivery is at most once. See [setup and event details](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
