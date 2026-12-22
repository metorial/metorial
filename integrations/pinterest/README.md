# <img src="https://provider-logos.metorial-cdn.com/pinterest.png" height="20"> Pinterest

Create, manage, and analyze Pins and Boards on Pinterest. Manage advertising campaigns, ad groups, audiences, and targeting. Track conversions via server-to-server connection. Access organic and ad performance analytics. Manage product catalogs and shopping ads. Discover trending topics and categories. Read user account information and manage business accounts with member access and asset permissions.

## Events

Enable **Pinterest Campaign Created** and pick one ad account. The connection
needs `ads:read` and Owner, Admin, Analyst, or Campaign Manager access.
The first check records a baseline; later checks run every 15 minutes.
`campaign.created` returns the campaign ID, ad account ID, name, status,
and creation time, for example `{"campaignId":"549755885176","adAccountId":"549755885175","name":"ACME Tools","status":"ACTIVE","createdAt":"2015-05-27T16:39:04.000Z"}`.
Delivery is deduplicated by ad account and campaign ID; updates and campaigns
that disappear before they are listed are not reported.
See [List campaigns](https://developers.pinterest.com/docs/api/v5/campaigns-list/).

## Tools

### Create Pin

Create a new Pin on Pinterest. Supports image pins (via URL), video pins, and carousel pins with multiple images. The pin will be saved to the specified board.

### Delete Pin

Permanently delete a Pin. This action cannot be undone.

### Get Analytics

Retrieve analytics data for the user account, a specific pin, or an ad account. Provides metrics like impressions, saves, clicks, and engagement over a date range.

### Get Pin

Retrieve details of a specific Pin by its ID. Returns the pin's metadata including title, description, media, board info, and metrics.

### Get Trends

Discover trending topics and product categories on Pinterest for a specific region. Useful for content strategy, understanding popular interests, and identifying trending products.

### Get Terms

Retrieve Pinterest search term ideas. Supports related terms for topic expansion and suggested terms for popular search completions.

### Get User Account

Retrieve the authenticated user's Pinterest account information, including username, profile image, account type, and follower/following counts.

### List Ad Accounts

List ad accounts accessible to the authenticated user. Includes account details like name, country, currency, and permissions. Can also retrieve a specific ad account by ID.

### List Boards

List boards owned by the authenticated user. Supports pagination and filtering by privacy type. Can also search boards by keyword.

### List Campaigns

List advertising campaigns for a given ad account. Supports filtering by campaign IDs and entity status. Can also list ad groups and ads within campaigns.

### List Catalogs

List product catalogs, catalog feeds, catalog items, or product groups. Provides access to shopping catalog data for managing product listings on Pinterest.

### List Pins

List pins owned by the authenticated user. Supports pagination and filtering by pin type. Can also list pins on a specific board or board section.

### Manage Audience

Create or list custom audiences for ad targeting. Audiences can be based on customer lists, engagement, website visitors, or act-alike audiences.

### Manage Board Section

Create, update, delete, or list sections within a Pinterest board. Board sections help organize pins into subcategories within a board.

### Manage Board

Get, create, update, or delete a Pinterest board. Use this to organize pins into themed collections. Supports public and secret board creation and modification.

### Save Pin

Save an existing Pinterest Pin to a board or board section owned by the authenticated user.

### Search Pins

Search for pins by keyword. Returns matching pins from the authenticated user's content. Useful for finding specific pins across boards.

### Send Conversions

Send conversion events to Pinterest via the Conversions API. Supports web, in-app (Android/iOS), and offline events. Events are automatically deduplicated against the Pinterest Tag.

### Update Pin

Update an existing Pin's metadata. Can modify title, description, link, alt text, note, or move the pin to a different board or section.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
