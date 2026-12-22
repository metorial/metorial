# Nutshell API coverage

Official documentation distinguishes the primary REST API from the JSON-RPC API,
which remains supported indefinitely. Existing integer-ID tools preserve JSON-RPC
semantics; the custom-field definition tool uses current REST discovery.

| Capability | Tools |
| --- | --- |
| Contacts and companies | Create, get, update, find; generic revision-aware delete |
| Leads | Create, get, update, find; documented status/outcome and relationship handling |
| Activities | Create and find; generic get and delete |
| Tasks | Create; generic get and delete |
| Notes | Add to contacts, companies or leads; generic get and delete |
| Discovery | Current user and instance, products, pipelines/stages, users/teams, activity types, sources, custom fields |
| History and search | Universal CRM search and contact/company/lead timelines |

Authentication uses HTTPS Basic authentication with an API key. Impersonation and
user permissions apply. JSON-RPC success envelopes can contain application errors;
HTTP success alone does not confirm an operation. Updates and deletion use revisions,
and deletion does not allow revision bypass. File delivery, outreach, merge,
notification settings, sales-process management, and account administration are
outside this tool surface.

## Events

Enable Lead Created, Contact Created, or Company Created with an API key that can
read the [REST event feed](https://developers.nutshell.com/reference/975fac2bed2a6a346717a88cfcdb9324).
These triggers use authenticated polling because the [outgoing webhook guide](https://developers.nutshell.com/docs/working-with-webhooks)
does not document delivery authentication. No webhook setup is needed.

The triggers report `leads.created`, `contacts.created`, and `accounts.created`
for `create` timeline entries. Example: `{"eventId":"372059-events","createdTime":1506547948,"entityType":"leads","entityIds":["123-leads"],"actorId":"1-users"}`. IDs are the REST API's typed IDs; `createdTime` is Unix seconds. The feed event ID is the deduplication key.

Polling starts at activation and runs every 15 minutes. It trails current time by one minute to allow events to become visible and advances through up to an hour of history and eight feed pages per poll. Backlog resumes from the provider continuation. Delivery depends on durable checkpoint support and on history remaining visible to the key; records that become visible after their time window has been processed may be missed. Updates and deletions are not included.

References: [developer hub](https://developers.nutshell.com/),
[authentication](https://developers.nutshell.com/docs/api-authentication),
[JSON-RPC guide](https://developers-rpc.nutshell.com/),
[method contracts](https://developers-rpc.nutshell.com/detail/class_core.html),
[API IDs](https://developers.nutshell.com/docs/api-ids), and
[custom-field discovery](https://developers.nutshell.com/reference/6f66fdf709475681e4e16528980ec105).
