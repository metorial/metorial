# Meta Ads

Create, manage, and optimize ad campaigns across Facebook, Instagram, Messenger, and WhatsApp. Build and configure campaigns, ad sets, and ads with targeting, budgets, and creatives. Retrieve performance insights including impressions, clicks, spend, conversions, and ROAS with configurable breakdowns. Manage custom audiences from customer data, website traffic, or app activity, and create lookalike audiences. Upload and manage ad creatives including images, videos, and carousels. Send server-side conversion events via the Conversions API. Discover businesses, ad accounts, Pages, and product catalogs for dynamic ads. Retrieve lead ad submissions. Access the public Ad Library for competitive research.

## Events

Enable **Campaign Created**, **Ad Set Created**, or **Ad Created** for the
connection’s configured ad account. The connection needs `ads_read` or
`ads_management` and access to the account’s activity history. Events begin
after activation, are checked every 15 minutes, and are read with a 30-minute
delay. For example, `ad.created` returns
`{"adAccountId":"act_123","objectId":"456","name":"Example","createdAt":"2026-12-21T18:05:00.000Z"}`.
Delivery is deduplicated by account, event type, and object ID. Only creation
records visible in the [activity history](https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-activity) are reported.

Enable **Lead Created** and choose a Page and lead form to receive each new
submission with its answers. The connection needs `leads_retrieval`,
`ads_management`, `pages_show_list`, `pages_read_engagement`, and
`pages_manage_ads`, and a person who can advertise on the Page and ad account.
The default OAuth permissions do not include `pages_show_list` or
`pages_manage_ads`; a system user token with them can be used instead. New
leads are checked every 15 minutes. See
[retrieving leads](https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
