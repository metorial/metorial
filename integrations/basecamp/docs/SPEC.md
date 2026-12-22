# Basecamp API scope

OAuth connects a 37signals identity. Discover accessible Basecamp accounts with `list_accounts`, then pass the selected `accountId` to account-scoped tools. Existing saved account IDs remain a compatibility fallback.

The integration provides project discovery and management, to-do lists and to-dos, message boards, comments, Campfire messages, schedules, people, and the current user's profile. Use `get_project` to find enabled dock tool IDs.

Updates to projects, to-do lists, to-dos, and non-recurring schedule entries read the current resource before sending the update so omitted fields are preserved. Recurring schedule entries require editing in Basecamp. Concurrent edits between the read and update can still overwrite each other. Collection tools currently return the first API page.

## To-do activity

Select an authorized Basecamp account ID from `list_accounts`. `todo_created` and `todo_completed` read the [account timeline](https://github.com/basecamp/bc3-api/blob/master/sections/timeline.md#get-timeline) using the existing OAuth connection. The first poll records the activation time; subsequent polls read every 15 minutes with a 15-minute overlap. Output includes `accountId`, `projectId`, `projectName`, `title`, `occurredAt`, optional `url`, and the timeline `activity`. For example, a completion in project `2085958505` has type `todo.completed` and ID `195539477:1052473966` (account and timeline event IDs). Those IDs also deduplicate overlapping reads.

The timeline contains only recent activity visible to the connection. A scan stops at the first page that is more than an hour older than the window, and looks back at most 24 hours, so older outages or late entries outside the overlap can be missed. If a window cannot be read within 20 pages, polling fails without advancing the checkpoint. Basecamp's [webhook protocol](https://github.com/basecamp/bc3-api/blob/master/sections/webhooks.md) does not document a callback signature.

Official references:

- [Authentication and account discovery](https://github.com/basecamp/bc-api/blob/master/sections/authentication.md)
- [People and current profile](https://github.com/basecamp/bc-api/blob/master/sections/people.md)
- [Projects](https://github.com/basecamp/bc-api/blob/master/sections/projects.md)
- [To-do lists](https://github.com/basecamp/bc-api/blob/master/sections/todolists.md)
- [To-dos](https://github.com/basecamp/bc-api/blob/master/sections/todos.md)
- [Schedule entries](https://github.com/basecamp/bc-api/blob/master/sections/schedule_entries.md)
- [Messages](https://github.com/basecamp/bc-api/blob/master/sections/messages.md)
- [Comments](https://github.com/basecamp/bc-api/blob/master/sections/comments.md)
- [Campfires](https://github.com/basecamp/bc-api/blob/master/sections/campfires.md)
