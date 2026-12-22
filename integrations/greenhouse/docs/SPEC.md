# Greenhouse capability specification

Harvest v3, OAuth bearer authentication, fixed official API origin. Custom client credentials and approved partner authorization-code credentials support refresh. Retired API keys and `onBehalfOf` configuration fail locally with reconnection instructions.

23 public tools retain 19 existing keys: candidate list/get/create/update, application list/get/advance/reject, job list/get/create, offer list, user list/get, department list, office list, interview list, candidate notes and candidate tags. Additions: `get_current_context`, `list_rejection_reasons`, `list_application_attachments`, `download_application_attachment`.

Inputs retain the existing property types, optionality and enum values. Unsupported v1 combinations fail explicitly before requests. Lists add optional opaque cursors and return the provider’s next-page state. Data schemas allow omitted and nullable documented fields. Removed expanded relationships are omitted, while v3 relationship IDs remain available. Numeric resource IDs must be positive safe integers represented exactly.

Writes validate required v3 payloads and resource ownership. Candidate responses confirm requested fields. Application changes read back exact candidate/application/job relationships and the resulting stage or rejection state. Stage moves can run provider automation; rejection emails are requests for scheduling rather than proof of delivery. Tag writes act on exact candidate membership records. No automatic retry, hidden extra application creation, global tag deletion or job deletion is provided.

File discovery excludes signed download URLs from ordinary metadata. Downloads verify application ownership, then provide the provider file URL without forwarding OAuth credentials. Renewal refetches the same file ID and application binding after the documented seven-day URL lifetime.

## Interview event callbacks

The `interview_events` manual group maps Greenhouse's `interview_scheduled`
action to `interview_scheduled_or_updated`. Scope the callback to the intended
authorized connection's organization ID, client ID and token subject (if
present), shown by `get_current_context`. Save setup before a Greenhouse
operator with **Manage and configure webhooks** creates and tests the webhook
in Dev Center. Delete it there when no longer needed. The
[Harvest webhook API](https://harvestdocs.greenhouse.io/reference/post_v3-webhooks)
is partner-only and the integration does not request its management grants.

The [Recruiting Webhooks reference](https://developers.greenhouse.io/webhooks.html#interview-scheduled-or-updated)
documents the signed organization ID; it must match the registration and the
connection. Matching also requires the connection's client ID and token
subject to match the saved recipient. Signed setup pings acknowledge the saved
endpoint without emitting events. An active webhook is not proof of delivery
because rejected requests can still be acknowledged. Confirm that a test
interview reaches the intended recipient. All-day interviews retain
`allDayStartOn` and `allDayEndOn` as calendar dates, even when the timed fields
are null. Example mapped output:

```json
{"organizationId":"123456","deliveryId":"example-delivery","interviewId":"31087450","applicationId":"71980812","startsAt":"2026-11-02T15:00:00.000Z","interview":{"id":31087450,"application_id":71980812,"starts_at":"2026-11-02T15:00:00.000Z"}}
```

The event ID is a digest of the signed body so changing the unsigned delivery
header does not defeat deduplication. Greenhouse provides no signed delivery
time, so identical payloads are deduplicated only within the callback's
24-hour window. Greenhouse documents up to seven attempts over about 15 hours.
Interviewer-only changes and interview cancellation or deletion are not covered
by the scheduled-or-updated event.
