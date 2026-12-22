# <img src="https://provider-logos.metorial-cdn.com/facebook.svg" height="20"> Facebook

Manage Facebook Pages, publish posts, photos, videos, and links to Pages. Access user profile data including name, email, and birthday. Read ad accounts, list campaigns, track ad performance, and retrieve marketing insights. Read and manage comments, list reactions, and inspect shares on posts. Retrieve Page and post analytics including reach, engagement, and demographics. Subscribe to and retrieve leads from Lead Ads. Send and receive messages via Page Messenger. Search for places, pages, and public objects.

## Tools

### Get Ad Insights

Retrieve ad account information and campaign performance insights. Can list ad accounts, list campaigns, or get performance metrics for a specific campaign. Use \

### Get Leads

Retrieve leads from Facebook Lead Ad forms. Can list available lead forms for a Page, or fetch leads submitted to a specific form. Requires the \

### Get Page Insights

Retrieve analytics and insights for a Facebook Page. Returns metrics such as reach, impressions, engagement, page views, and fan demographics. Provide specific metric names or use the defaults. Supports filtering by date range and aggregation period.

### Get Post Insights

Retrieve analytics and insights for a Facebook Page post. Returns post-level metrics such as engagement, clicks, reactions, and any explicitly requested Graph API post insight metrics.

### Get Posts

Retrieve posts from a Facebook Page or user timeline. Returns post content, engagement metrics (likes, comments, shares, reactions), and metadata. Provide a \

### Get Reactions

List visible Facebook reactions for a post, comment, photo, video, or other object that supports the Graph API reactions edge.

### Get User Profile

Retrieve a Facebook user's profile information including name, email, birthday, location, and profile picture. Use \

### List Pages

List all Facebook Pages that the authenticated user manages. Returns page details including name, category, follower count, and page link. Requires the \

### Manage Comments

Read, create, update, delete, or hide comments on a Facebook post or object. Use \

### Manage Post

Update or delete an existing Facebook post. Use \

### Publish Content

Publish a post, photo, or video to a Facebook Page. The tool automatically retrieves the Page access token. Supports scheduling feed posts for future publication. Use \

### Search

Search for Pages or Places on Facebook. Returns matching results with basic details such as name, category, and location (for places).

### Send Page Message

Send a message from a Facebook Page to a user via Messenger. Can also list conversations and retrieve message history for a Page. Requires the \

## Events

Enable **New Page Post** on a Facebook connection with permission to list and read its Pages. No webhook setup is required. The trigger checks for newly published posts every 15 minutes. Its first check establishes a baseline; existing posts and edits do not trigger it. Each event includes the Page and post IDs, Page name, publication time, and, when available, the message and permalink.

The event ID combines the Page and post IDs to deduplicate overlapping checks. See the [event specification](docs/SPEC.md#events) and Meta’s [published Page posts reference](https://developers.facebook.com/docs/graph-api/reference/page/published_posts/).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
