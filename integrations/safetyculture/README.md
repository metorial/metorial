# SafetyCulture

Manage inspections, templates, corrective actions, issues, assets, and inspection schedules in SafetyCulture, now Mitti. Discover organization/group connections, site IDs, and asset types before assigning work or creating assets.

Connect with a user or service user API token. API access requires a Premium or Enterprise plan, and each operation uses the token owner's permissions and content access. The SafetyCulture API host remains supported by Mitti.

Inspection exports produce downloadable PDF or Word files. A processing export returns its status; repeat the same request until it is ready. Legacy inspection schedule endpoints remain supported, and schedules run in the token owner's profile timezone.

Enable Inspection Started callbacks on an administrator or appropriately privileged service-user connection. The source registers automatically for the organization; see [Mitti webhooks](https://developer.mitti.com/reference/webhooks) for permissions and delivery behavior.

See [the integration specification](docs/SPEC.md) and [the official API reference](https://developer.mitti.com/reference/introduction).
