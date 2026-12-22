# Linkly

Create and update branded short links, individually or in batches of up to 1000. Configure domains, slugs, UTM parameters, smart redirects, retargeting pixels, and expiry settings. Retrieve links, click analytics, and grouped traffic counts, or download analytics as CSV or TSV. Discover workspaces and domains, delete links, and manage click and link lifecycle webhooks.

Connect with an API key and workspace ID from Linkly Settings → API Keys. Requests use the current API host and Bearer authentication. Existing comma-separated analytics link filters remain supported alongside hyphen-separated IDs.

See the [API reference](https://linklyhq.com/url-shortener-api-reference), [link API guide](https://linklyhq.com/support/link-shortening-api), and [analytics guide](https://linklyhq.com/support/analytics-api).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

## Events

Triggers for link clicked and link created across the workspace. The webhook is added and removed automatically; Linkly webhooks need a paid plan and an Admin or Owner key. Linkly does not sign or retry deliveries, so the receive URL carries a secret token and failed deliveries are lost.
