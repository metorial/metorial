# Re:amaze Integration

## Authentication

HTTPS Basic Auth uses the user's login email and API token. API requests use `https://{brandSubdomain}.reamaze.io/api/v1`; the subdomain must be a DNS label, not a URL. Permissions follow the authenticated user. There is no OAuth refresh flow.

## Tool surface

The integration exposes 35 tools:

- Conversations: list, get, create, update, add message, list messages.
- Contacts: list, create, update, list identities, create identity by email or by an existing mobile/social identifier.
- Contact notes: list, create, update, delete.
- Articles: list/search, get, create, update.
- Channels: list, get.
- Response templates: list/search, get, create, update.
- Staff: list, create.
- Reports: volume, response time, staff, tags, channel summary through `get_report`.
- Satisfaction ratings: list/filter.
- Status page: list/get/create/update incidents, list systems.

## Conversation history

`list_messages` accepts optional conversationSlug, page (default 1), filter (staff/customer), sentBy, tag, category, numeric origin, startDate, endDate, and includeOriginalBody. It calls the conversation-scoped message endpoint when a slug is supplied, otherwise the brand-wide endpoint.

Each call returns one provider page, newest first, with page/pageSize/pageCount/totalCount/hasMore/nextPage and typed messages. Provider counts can omit the initial message. A full page always continues, even at the reported last page; callers may receive a final empty page. Bodies are not truncated. Messages retain sender, recipients, timestamps, origin/originId, visibility, conversation/channel metadata and attachment metadata. Original HTML is included only when requested and supplied by Re:amaze. File downloads are not performed.

Visibility 0 means regular, 1 internal note, and 2 collision-detected message; other provider values are preserved. Transport origin is not the author's staff/customer role. Pagination must continue until hasMore is false before describing a retrieved thread as complete.

`get_conversation` remains a summary tool. It exposes the initial body plus latest customer and staff summaries, and supports reference/origin lookup. Conversation listing dates filter latest customer-message activity, whereas message listing dates filter message creation. Status help includes codes 0 through 9.

Message and conversation writes expose notification, autoresolve and survey suppression. Message origin IDs support duplicate identification. Brand moves require a destination email channel. Existing create/update assignee payload distinctions are retained.

## Contact and content behavior

Contact identities are typed. Attaching an identity already owned by another contact transfers its associated messages/data; Facebook identity creation is unsupported.

`create_contact_identity_by_identifier` targets the documented alternative identity-creation endpoint with `identifier_type` set to mobile, facebook, twitter, or instagram. The existing email-based identity tool is preserved. New identity types remain email, mobile, twitter, instagram, and igsid.

Notes use contact-scoped endpoints and flat body/creator_email/created_at payloads. Create/update responses may contain a single note or a note collection: creation identifies one new matching note against pre-write IDs, and update selects the requested ID. Ambiguous creation never claims a specific note was created. Deletion requires contactIdentifier and noteIdentifier (or the legacy numeric noteId). Note identifiers are opaque strings, including UUIDs; legacy numeric noteId is only returned when safely numeric.

Articles support published/draft/internal status and topic slugs. Response templates support personal/shared visibility. Staff listing is paginated; creation accepts an optional password, can affect billing, and sends no invitation email.

Reports and satisfaction ratings default to all account brands; optional brand filters retain that provider behavior. Ratings support creation/update date filters. Existing numeric identifiers are normalized from decimal strings only when safe; malformed or unsafe values produce an actionable error rather than losing precision. Incidents and systems expose canonical string identifiers, including UUIDs, alongside optional legacy numeric aliases. Incident update and system-association identifiers are retained for follow-up changes.

## Compatibility and release

Version 0.3.0 preserves existing tool keys, input field types and enum meanings, adding one tool for identity creation on contacts without an email. All input schemas are top-level objects. Validation and API failures produce structured service errors. Requests have bounded timeouts and do not automatically retry writes.

Missing credential state is rejected before requests. Conversation status validation accepts integer codes 0 through 9 without changing the public number input type, and conversation updates reject empty payloads. Message writes reject a sender name without an email and validate the returned body and visibility before reporting a posted message; unexpected responses direct callers to inspect the thread before retrying.

## Conversation events

Enable `conversation_created` (`conversation_events` group) with the existing brand subdomain, login email, and API token. The trigger uses the brand's [conversation list](https://www.reamaze.com/api/get_conversations), including archived conversations via `filter=all`. The signed [Custom SMS callback](https://support.reamaze.com/kb/channel-settings/custom-sms-channels) is for sending staff replies through an SMS provider, not general conversation delivery.

This is a best-effort recent observer, not a complete creation feed. Polling runs every 15 minutes and requires persistent polling state. It starts without backfill. Each poll restarts at page one and checks up to 20 newest-first pages for conversations created in the preceding hour, ending one minute before the poll. The overlapping scans may find recently missed conversations later; repeated observations use the same event ID. The API only offers mutable numbered pages, and its date filters are for latest customer messages, so no page number or time is saved as proof of a complete scan.

The trigger can return observed events even if it runs out of pages in its budget or detects page shifts. It logs those conditions and gaps exceeding the lookback. Unread records can age out after sustained traffic or an outage; deleted, late-visible, or shifted records may also be missed. Replies, edits, and status changes do not emit events; status is the snapshot observed on the conversation.

`conversation.created` uses `<brandSubdomain>:conversation:<conversationSlug>:created` for the event ID and deduplication key. Example output:

```json
{
  "brandSubdomain": "example",
  "conversationSlug": "knock-knock",
  "channelSlug": "support",
  "subject": "Knock, knock?",
  "status": 0,
  "createdAt": "2026-12-21T18:05:00Z"
}
```

## Provider references

- [API introduction and resource index](https://www.reamaze.com/api)
- [Conversation summaries](https://www.reamaze.com/api/get_conversation)
- [Messages and pagination](https://www.reamaze.com/api/get_messages)
- [Contact notes](https://www.reamaze.com/api/get_notes)
- [Contact identities](https://www.reamaze.com/api/post_identities)
- [Message creation](https://www.reamaze.com/api/post_messages)
- [Conversation updates](https://www.reamaze.com/api/put_conversations)
- [Satisfaction ratings](https://www.reamaze.com/api/get_satisfaction_ratings)
