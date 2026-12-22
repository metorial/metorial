# <img src="logo.png" height="20"> Raisely

Manage fundraising campaigns, donations, and supporter relationships for charities and nonprofits. Browse campaigns, fundraising profiles, donations, recurring subscriptions, supporters, and campaign products. Look up individual profiles, donations, and subscriptions, and confirm the connected account and its organization. Create and update profiles, import donations, manage recurring giving and profile posts, upsert supporters with tags and interaction notes, and submit campaign messages.

Connect with a Raisely campaign private key. Use `list_campaigns` to discover campaign UUIDs and the corresponding list tools to discover record UUIDs. Request private custom fields only when needed and permitted by the connection.

Enable campaign events for donations, recurring gifts, fundraising profiles and badges, supporters, orders, or profile posts. A campaign private key must be able to manage webhooks for the selected campaign. Webhooks are managed automatically. Events carry Raisely's event UUID and the affected resource; deliveries may arrive out of order. See [Raisely's event reference](https://developers.raisely.com/docs/available-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
