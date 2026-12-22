# <img src="logo.png" height="20"> Contentful GraphQL

Read published entries, preview drafts with explicit `preview: true` arguments, and inspect the generated schema. Native queries support filters, sorting, locale arguments, linked content, rich-text references, assets and offset or cursor pagination.

Configure a delivery API token and optionally a separate preview token. Choose the US or EU region. Supply the key-authorized `spaceId` on each content/schema call and optionally an `environmentId` or alias. Existing stored space settings remain a fallback. The optional CMA token enables `list_spaces` account discovery; CMA access does not prove delivery or preview key access. Without CMA, obtain the space/environment from API-key settings.

Queries are read-only but consume API quota and can resolve configured external references. The complete JSON request is limited to 8 KiB and responses to 8 MiB. Partial native data and errors remain visible. Asset URLs are content metadata; this integration does not download media, modify content or register webhooks.

## Asset publication events

Enable `asset_published` with the existing Delivery API token and select a space that the key can read. Select the exact environment ID (not an alias), or use the connection's environment if it is an ID. The callback uses the connection's US/EU region. It does not need a preview or management token or a webhook.

The callback checks for newly published assets every 15 minutes. A typical output is `{"assetId":"KTsF62Q4gg60q6WCsWJw8","spaceId":"example-space","environmentId":"master","publishedAt":"2026-09-09T08:49:33.501Z"}`. The event ID combines region, space, environment, asset and publication timestamp, so retrying the same publication does not create a new event.

There is no backfill before activation and no unpublish or delete event. The API exposes only the latest publication for currently visible assets, so quick republishes or assets removed before a check can be missed. Checks start with a window of up to one hour, with a one-minute visibility delay. If more than 1,000 assets match, the callback narrows the window from the same start and advances only after reading a complete result. If a single millisecond still exceeds the limit, the callback stops advancing. If it stays blocked, recreate the callback to resume from the current time without replaying missed publications. [Asset schema and system fields](https://www.contentful.com/developers/docs/references/graphql/schema-generation/) · [Publication-date filters](https://www.contentful.com/developers/changelog/number-and-date-comparison-filters-for-sys-properties/)

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).
