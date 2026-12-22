# Curated API integration

Curated supports publication discovery, newsletter issue reads and draft creation/deletion, collected-link management, email subscriptions, and category discovery. Publishing issues and creating text items require the Curated web interface.

## Authentication and discovery

Use the Account API Key from the Curated account page. The API uses `Authorization: Token token="API_KEY"` over HTTPS at `https://api.curated.co/api/v3`. No OAuth or refresh flow applies. Call `list_publications` to discover publication IDs; setup requires no publication ID.

## Tools

- `list_publications`: account-accessible publication IDs, names, and subdomain keys.
- `list_issues`: published/draft filtering, optional engagement statistics, and pagination (default 10, maximum 250 per page). Database IDs are exposed when returned so draft issues can be retrieved or deleted.
- `get_issue`: fetch a published issue by issue number or database ID; draft issues require the database ID. Includes category codes, text/link content, embedded links, and requested statistics.
- `create_draft_issue`: create a draft using publication defaults.
- `delete_draft_issue`: delete a draft by database ID. Published issues cannot be deleted.
- `list_links` and `get_link`: browse unassigned collected links or retrieve a specific link.
- `create_link`: collect a URL with optional title, description, image URL, and category code.
- `update_link`: change link fields or move a link into a draft issue. An empty `issueId` moves it back to collected items. Published links cannot be updated.
- `delete_link`: permanently remove a collected link.
- `list_subscribers`, `get_subscriber`, and `list_unsubscribers`: read email audience records. Lists support pagination (default 100, maximum 500 per page).
- `subscribe_email`: add an email address, preserving publication welcome-email and double-opt-in behavior. Set `sync` only when synchronizing subscribers who already opted in elsewhere.
- `unsubscribe_email`: unsubscribe an email address.
- `list_categories`: category codes, names, sponsorship flags, and sponsored link limits.

Successful data-returning tools include the complete provider response in `raw`, preserving additional fields and nulls. Typed optional summaries omit nulls; required values are validated. HTTP failures, unsuccessful API operations, invalid inputs, and malformed required response fields produce service errors. List responses without an expected array do not silently become empty results.

No current-user/profile endpoint is documented. The integration does not include file-generation or download tools. Curated is one product, so separate tool categories are unnecessary.

## Events

Enable a trigger and select an authorized publication. If entering a
publication ID directly, use `list_publications`. Curated documents native
automation through its [Zapier integration](https://support.curated.co/integrating-curated-with-other-services-using-zapier)
but does not document public webhook registration or verification for Account
API Keys. These watches poll the [public API](https://support.curated.co/api)
every 15 minutes using the connected account's access.

| Trigger | Event type | Additional output |
| --- | --- | --- |
| `issue_published` | `issue.published` | `number`, `title`, `summary`, `url`, `publishedAt` |
| `email_subscribed` | `email.subscribed` | `email`, nullable `recordedAt` |
| `email_unsubscribed` | `email.unsubscribed` | `email`, nullable `recordedAt` |
| `link_collected` | `link.collected` | `title`, `url`, `observationRevision`, nullable `category` and `createdAt` |

Every event includes `publicationId`, `resourceId`, and `observedAt`.
For example, issue number `2` from publication `4513` has `resourceId: "2"`
and event ID `issue.published:4513:2`. Other event IDs use the same pattern,
except collected links append the saved `observationRevision`, for example
`link.collected:4513:10:4`. This lets the same link re-enter collected items
with a new event ID while retries of the same snapshot use the same ID.
Identical event IDs deduplicate for up to 24 hours. `observedAt` is the snapshot
time, not necessarily when the provider updated the underlying record.

The first successful snapshot stores IDs without sending existing records.
Later runs compare each list with the previous complete snapshot. Changes
that appear and disappear between polls can be missed; moving a link back
from a draft can produce a collected-link event. Lists are read in full (250
issues or 500 audience records per page, up to 300,000 rows per poll), and
failed reads preserve the previous checkpoint. A row absent from one read is
remembered until the next, so paging shifts on a busy list do not report it
again. Beyond 100,000 rows only the 100,000
highest record IDs are compared, so a change to an older record, such as a
long-standing subscriber unsubscribing, can be missed.
These watches require saved polling state.

## Official documentation

- [API setup and authentication](https://support.curated.co/help/getting-started-with-the-api)
- [Publications](https://support.curated.co/help/retrieving-publications-with-the-api)
- [Issues](https://support.curated.co/help/managing-issues-with-the-api)
- [Links](https://support.curated.co/help/managing-links-with-the-api)
- [Email subscribers](https://support.curated.co/help/managing-email-subscribers-with-the-api)
- [Categories](https://support.curated.co/help/retrieving-categories-with-the-api)
