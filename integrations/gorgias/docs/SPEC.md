# Gorgias integration

Gorgias provides per-account helpdesk APIs at `https://{subdomain}.gorgias.com/api`.

## Authentication

Connections support user API keys with HTTP Basic authentication and OAuth2
Bearer tokens. The account subdomain belongs to authentication setup and is saved
with the credentials. Existing stored configuration subdomains remain a fallback
for older connections. OAuth code exchange and refresh use form-encoded requests
with HTTP Basic client authentication. Refresh preserves a previous refresh token
when the provider omits a replacement. Zero or missing token lifetime uses the
documented 24-hour lifetime; positive provider lifetimes are retained.

## Tools

- Tickets: list, get, create, update, delete, and manage ticket tags.
- Messages: create customer/agent messages and internal notes, and list messages.
- Customers: create, update, get, list, and merge secondary customers into a target.
- Tags, macros, and rules: list, create, update, and delete.
- Discovery: get the current user, list/get users, list teams, list saved ticket views,
  and get account information.
- Feedback and search: list satisfaction surveys and search resources.

Use `list_teams` before assigning a ticket to a team. Use `list_views` to discover a
saved view and supply its ID to `list_tickets` for documented ticket filtering.
Lists use cursors and a page limit between 1 and 100. Search uses a maximum of 50
results and defaults to customer search; legacy ticket search and cursor inputs
remain available but are not fully described in the current public reference.

Messages created through these tools use `via: api`. Incoming messages reference a
customer sender. Outgoing messages and internal notes reference an agent sender,
with the current user as the default. Internal notes use `internal-note` and are
private. Outgoing email must route from a connected Gorgias email integration;
`sourceFromAddress` can differ from the agent's email. Message creation does not
prove delivery, which occurs asynchronously in Gorgias.

Ticket priority supports `critical`, `high`, `normal`, and `low`; the existing
`urgent` input remains an alias for `critical`. Rule logic is supplied as
JavaScript `code`. Events map to comma-separated `event_types`, enabled state maps
to `deactivated_datetime`, and higher numeric priority executes first. Legacy
conditions/actions inputs remain in the schema and report a remediation error.
Macro actions accept provider `type`, `name`, `title`, and `arguments`; `args`
remains an alias for `arguments`.

## Events

The `ticket_webhooks` group automatically creates HTTPS
[HTTP integrations](https://developers.gorgias.com/reference/create-integration)
for the connected account. Use an account owner/admin API key or an OAuth
connection with `account:read`, `integrations:read`, and `integrations:write`
and permission to manage integrations. Each notification type has its own HTTP
integration; Gorgias does not allow assignment or status updates to be combined
with other types. The supported provider topics are `ticket-created`,
`ticket-updated`, `ticket-self-unsnoozed`, `ticket-assignment-updated`,
`ticket-status-updated`, and `ticket-handed-over`. Trigger keys replace hyphens
with underscores. Handover requires the corresponding Gorgias feature setup.

The notifications contain `account`, `topic`, `ticketId`, and `occurredAt`.
For example, `ticket_created` for ticket 987 maps to `ticket.created` with
`output.ticketId: 987`. HTTP integration templates do not return a delivery ID,
so deduplication uses the account, topic, and ticket ID, plus the ticket's
update timestamp for non-creation events. Updates with the same timestamp may
coalesce. Ticket timestamps over 24 hours old or more than five minutes ahead
are ignored. These are [best-effort deliveries](https://docs.gorgias.com/en-US/connect-external-apps-to-gorgias-and-create-sidebar-widgets-81822):
Gorgias waits five seconds, may
retry an unreachable endpoint up to three times, and does not retry error
responses or header-authenticated read timeouts. Per-integration HTTPS header
authentication is used; the secret is not in the notification payload.

The `account_activity` group reads the [event log](https://developers.gorgias.com/reference/list-events)
with account read access and `events:read` for OAuth. It polls every 15 minutes
from an initial baseline, with a 30-second holdback and a five-minute reread for
log rows that appear late. The six provider topics
served by `ticket_webhooks` are omitted. Each polling window covers up to one
hour and at most ten 100-row pages. Failed or incomplete reads do not advance
the persistent checkpoint.

| Trigger | Provider event families |
| --- | --- |
| `ticket_activity` | `ticket-*` except `ticket-message-*` and the six HTTP topics |
| `ticket_message_events` | `ticket-message-*` |
| `customer_events` | `customer-*` |
| `satisfaction_survey_events` | `satisfaction-survey-*` |
| `facebook_events` | `facebook-*` |

Activity includes `account`, `eventId`, `eventType`, `occurredAt`, associated
object and user IDs where available, and the original event. For example, a
`ticket-closed` event with event ID 1234 maps to `gorgias.ticket-closed` with
`output.eventId: 1234`. Deduplication uses the account and provider event ID.

## Sources

- [OAuth2 setup](https://developers.gorgias.com/docs/set-up-oauth2-app-store)
- [User identity](https://developers.gorgias.com/reference/get-user)
- [Tickets](https://developers.gorgias.com/reference/list-tickets)
- [Messages](https://developers.gorgias.com/docs/create-a-new-message-in-ticket-via-api)
- [Customer merge](https://developers.gorgias.com/reference/merge-customers)
- [Rules](https://developers.gorgias.com/reference/create-rule)
- [Macros](https://developers.gorgias.com/reference/the-macro-object)
- [Teams](https://developers.gorgias.com/reference/list-teams)
- [Views](https://developers.gorgias.com/reference/list-views)
- [Search](https://developers.gorgias.com/reference/search-1)
