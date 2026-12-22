# <img src="logo.png" height="20"> PassSlot

Create and manage mobile wallet pass templates, generate personalized passes, download signed `.pkpass` files, and share passes by distribution link or email. Read pass values, status, and the full pass description; update values and status; and send manual push notifications when needed. Inspect template verification actions and distribution restrictions, manage scanner configurations, and discover available pass type identifiers. Template branding and payment settings remain available through template updates where the account plan supports them.

Authenticate with a PassSlot App Key from the dashboard. Scanner operations require an App Key with full access. Resource lists return the provider’s complete array; the REST API does not document pagination controls.

See [the capability reference](docs/SPEC.md) and [PassSlot REST documentation](https://www.passslot.com/developer/api/resources).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Events

Triggers for pass created, pass added to wallet, pass removed from wallet and pass scanned. Setup: add the receive URL under Webhooks in the PassSlot dashboard, enter its secret during setup and in the connection's optional Webhook Secret field, then verify and enable the webhook.
