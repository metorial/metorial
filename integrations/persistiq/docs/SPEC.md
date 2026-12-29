# PersistIQ Integration Specification

PersistIQ is a sales engagement platform for prospects and outreach sequences. This integration uses the current public REST API at `https://api.persistiq.com/v1`, authenticated using the `x-api-key` header. Find the key under Settings > Integrations > API Key.

## Supported workflows

- Create a prospect with the singular `lead` payload and explicit duplicate handling (`skip` by default, or `update`). An optional creator ID is discoverable through `list_users`.
- List prospects using email, status name/ID, and creation/update timestamp filters. Retrieve a prospect by hashed ID or email address.
- Update prospect contact/custom data, status name/ID, owner, bounce state, and opt-out state in a single PATCH request. Status values and owner IDs are discoverable through `list_lead_statuses` and `list_users`.
- List campaigns with name, owner, and prospect filters. Create a campaign with a name and selected owner, or duplicate an existing campaign for another owner.
- List campaign memberships, add a prospect with an optional sending mailbox, and remove a prospect using its lead ID. Omitting the mailbox uses the campaign owner mailbox. Team user results include mailbox IDs and email addresses.
- List configured prospect fields and statuses. Field output exposes a display label and API key for custom-field writes.
- Add and list Do Not Contact domains. These domains block outreach, including prospects already enrolled in campaigns.

List results expose `hasMore` from the provider's `has_more` flag and the optional `nextPage` continuation value. Page inputs remain numeric. The specification defines integer page inputs and string continuations without explaining their conversion or starting index; callers should preserve the returned continuation and verify pagination behavior in their account.

The existing `delete_campaign` key remains for compatibility. The current reference does not document campaign deletion; provider support for its legacy endpoint is unverified.

The API exposes all team users but no documented current-user or account identity endpoint. Authentication validates the key through the user list without attributing it to the first team member.

## Events

Enable `activity_recorded` on a connection with an API key that can list account events. Polling reads [`GET /v1/events`](https://api.persistiq.com/api-docs/v1/swagger.json) every 15 minutes. `activity.recorded` uses the provider event ID and preserves the provider's event type and nested details, for example `{"id":"event_1","eventType":"example_activity","createdAt":"2026-12-21T11:50:00Z","data":{"lead":{"id":"lead_1"}}}`. The public schema does not enumerate event type names. The provider's earlier API reference shows the same rows with `kind` and `event_at` and the details at the top level; both shapes are read, and the top-level details are returned in `data`.

The poll uses a saved checkpoint, a 30-minute overlap, and a two-minute indexing delay. Its first poll only records a starting point and reports nothing; later polls advance by at most one hour and stop on incomplete pages (20-page limit). Activity arriving outside the overlap can be missed. The webhook plugin has only one URL per category, so existing webhook settings are left unchanged.

## Sources and verification limits

- [Official API documentation](https://api.persistiq.com/api-docs)
- [Official OpenAPI specification](https://api.persistiq.com/api-docs/v1/swagger.json)
- [Do Not Contact domain behavior](https://help.persistiq.com/en/articles/806003-do-not-contact-domains)

Payloads and response mapping were audited against the current official OpenAPI specification. Provider acceptance and account permissions were not verified live. The official reference also documents events, replies, tags, and webhook-plugin settings; those capabilities are outside this focused tool refresh.
