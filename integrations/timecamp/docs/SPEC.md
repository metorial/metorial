# TimeCamp API integration

## Authentication

Get an API token from [Profile Settings](https://app.timecamp.com/app#/settings/users/me).
Requests use `Authorization: Bearer <token>` and the documented production base
URL `https://app.timecamp.com/third_party/api`. The token inherits the user's
permissions. Request limits depend on the account subscription and exceeding
those limits returns HTTP 429.

`get_current_user` returns the user's ID, profile, root group ID, and permissions.
`list_users` and `list_groups` provide account resource discovery.

## Time tracking

Time entries use the current v3 list, create, update, and delete routes. The
provider documents November 1, 2026 as the end of support for the corresponding
v1 routes. Existing public tool fields remain available, including
comma-separated task/user filters and the `me` user filter.

Create an entry with a duration or a start/end datetime pair. Datetime pairs
must be on the same date; split entries spanning midnight. If `date` is
omitted, the start datetime's date is used, or the current UTC date for a
duration-only entry. A missing entry deletion returns `deleted: false`.

`manage_timer` uses v3 status, start, and stop routes and returns the associated
time entry ID when available. Nullable task and timer metadata are omitted.

## Projects and tags

Projects are top-level tasks. `list_tasks` supports active, archived, and all
status filters. Creation handles the provider's dictionary response keyed by
task ID. Existing legacy task tag and billing fields remain supported by the
public task tools; the provider marks some of them deprecated in its reference.
The existing task deletion route is also deprecated, while its recommended
replacement queues asynchronous deletion.

Call `list_tag_lists` to discover tag list IDs. `manage_tag` requires a
`tagListId` when creating a tag, and an existing `tagId` when renaming one.
`list_tags` can query a specific list or collect tags across visible tag lists.

## Attendance

`get_attendance` accepts `date` for a single day, or `from` and `to` for a date
range. These map to the documented `from`, `to`, and `users` query parameters.
Attendance and other account features remain subject to provider permissions
and subscription availability.

## Existing client and invoice routes

The pre-existing client and invoice tool keys and routes are retained. The
current official OpenAPI reference does not describe `/clients` or `/invoices`;
their provider payloads and availability could not be confirmed in this refresh.
Their HTTP failures use the same structured API error handling as documented
routes, and creation does not claim success without a returned resource ID.

## Events

Enable `time_entry_changed` (`time_entry.changed`) with your TimeCamp API token. The `time_entries` group uses [the official v3 time-entry list](https://developer.timecamp.com/reference/dist/api-prod.yaml) every 15 minutes for the token owner's entries dated UTC yesterday through tomorrow, inclusive. The first successful scan saves a baseline without emitting. Subsequent scans emit when an entry is new to the snapshot or its revision changes.

The event and deduplication ID is the JSON pair `[entryId, revision]`. When available, `revision` is the provider's `last_modify`, returned as `lastModified` without an assumed time zone. If the timestamp is absent, `lastModified` is `null`, and the revision is `snapshot:` plus a stable fingerprint of the work date, start and end times, duration, billable status, task ID, and entry description.

Example output: `{"entryId":"1","userId":"1","taskId":"1","taskName":"First task","date":"2022-01-01","lastModified":"2022-01-01 14:28:30","durationSeconds":4210,"billable":true}`.

This observer requires durable polling state. It does not report deletions, backdated changes outside the date window, or intermediate revisions between polls. Changes with the same provider timestamp or identical fingerprint cannot be distinguished; returning to a previous fingerprint can be deduplicated. Scans over 2,000 entries fail without advancing state. TimeCamp offers [custom webhooks](https://marketplace.timecamp.com/en/custom-webhooks) by request, without a standard event or delivery contract.

## Sources

- [Official API reference](https://developer.timecamp.com/)
- [Official OpenAPI specification](https://developer.timecamp.com/reference/dist/api-prod.yaml)
- [API token and request limits](https://help.timecamp.com/help/api)
