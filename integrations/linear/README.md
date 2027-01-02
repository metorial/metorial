# <img src="https://provider-logos.metorial-cdn.com/linear.png" height="20"> Linear

Create, read, update, and delete issues across teams with support for priorities, labels, assignees, due dates, and workflow states. Manage projects that group related issues, and organize work into time-boxed cycles (sprints). Create and manage documents, comments, and file attachments. Search issues using vector similarity or rich filters. Configure teams, workflow states, and labels. Track customers and link them to issues.

## Tools

### Archive and Unarchive Issue

Archive an issue with its sub-issues, or bring it back, also from the trash within 30 days of deleting it.

### Create Issue

Creates a new issue in a Linear team. Supports setting title, description (Markdown), priority, assignee, labels, estimates, due dates, workflow state, parent issue, project, and cycle associations.

### Delete Issue

Moves an issue and its sub-issues to the trash. Linear deletes trashed issues for good after 30 days; until then "Unarchive Issue" brings them back.

### Get Issue

Retrieves a single Linear issue by ID with full details including sub-issues and the newest 50 comments. List Comments has all comments, their authors, and threads. With `detailed` it also returns the attached links and the milestone, cycle, avatars, and more.

### List Issue Changes

Lists the issues created or changed since a point in time, oldest change first, including archived and trashed ones. Made for keeping a copy of the issues up to date. Issues that share one time or change while you page are not lost. For the next round use the `serverTime` of the first page, less one minute, instead of the last cursor: a change can become visible a moment after its timestamp.

The feed shows what Linear reports as updated, which is not everything:

- Some background changes don't advance `updatedAt`.
- A new or finished sub-issue or a new comment need not update its issue, so the counts of an issue read earlier can be out of date.
- Issues that no longer match the filters, that the user lost access to, or that were deleted for good are not reported.

Load everything again from time to time to correct such differences.

### List Issues

Lists issues from Linear with optional filtering by team, assignee, project, cycle, workflow state or its type, label, priority, due date, and text. Returns paginated results.

### List Workflow States

Lists workflow states (issue statuses) across teams. Workflow states define the lifecycle of issues (e.g., Triage, Backlog, Todo, In Progress, Done, Canceled). Use this to find state IDs for creating or updating issues.

### Create Comment

Creates a new comment on a Linear issue. Supports Markdown formatting and @mentions using resource URLs.

### Create Cycle

Creates a new cycle (sprint) for a team in Linear. Cycles are time-boxed iterations that contain a set of issues.

### Create Document

Creates a new document in Linear. Documents support rich Markdown content and can be associated with projects.

### Create Label

Creates a new issue label. Labels can be scoped to a team or shared across the workspace.

### Create Project

Creates a new project in Linear. Projects group related issues across teams and support tracking progress with milestones and target dates.

### Link Attachment

Links a URL to an issue, with title, subtitle, icon, and metadata of your own. Linking the same URL again updates it.

### List Comments

Lists the comments on an issue with their replies, authors, and thread state.

### List Teams

Lists all teams in the workspace. Use this to discover team IDs needed for creating issues, cycles, and filtering.

### Get Current User

Retrieves the profile of the currently authenticated user, including their organization info. For a connection that acts as the app this is the app, which can delegate an issue to itself with its `userId`.

### Get Workspace Bootstrap

Retrieves in one call what an app needs before it shows issues: the current user, the organization, their teams with estimate scale and default state, and the workflow states, labels, people, open projects, and current cycles.

### Search Issues

Searches Linear issues using text/vector similarity search. Returns matching issues ranked by relevance.

### Update Issue

Updates an existing Linear issue. Supports changing title, description, priority, assignee, delegate, workflow state, labels, estimates, due dates, project, milestone, cycle, parent issue, and manual order.

### Update Issues

Applies the same change to up to 50 issues at once. Either all issues are changed or none.

## Acting as the app

"OAuth (as the app)" installs your Linear app in a workspace, which needs an admin of that
workspace. Everything is then done by the app instead of the person who connected it, as
[Linear recommends for agents](https://linear.app/developers/agents). People can delegate issues to
the app and mention it.

`createAsUser` and `displayIconUrl` of Create Issue and Create Comment name whom the app writes
for, which Linear shows as "Ada (via Example App)". They only work with such a connection.

## Limits

Linear refuses queries above 10,000 [complexity points](https://linear.app/developers/rate-limiting)
and allows a user 2,000,000 an hour. All lists stay below the first limit up to their largest
page. Points depend on the page size asked for, not on the number of results, so ask for small
pages when polling.

An error for a used up limit carries `retryAfter`, the seconds from Linear's `Retry-After` header,
and `rateLimitReset`, when the used up limit starts anew in UTC epoch milliseconds, as far as
Linear sends them.

Issues come with their basic fields. Ask for more with `detailed` (on by default only in List
Issue Changes) and `includeCounts`, which counts sub-issues and comments with one to four more
requests. A count that failed, or would need more requests than that, is missing.

Every tool that creates something takes an optional `id`, a UUID v4 made by the caller, so
that the new item can be looked up when the answer got lost. Linear doesn't document what it does
with an ID that is already taken, so look before you repeat a call. Attachments are the
exception: Linear keeps one per issue and URL, and linking the URL again updates it.

## Triggers

Subscribing to Team Issue Activity requires a workspace administrator’s
personal API key with Admin permission or an OAuth connection with the
`admin` scope. It doesn't work with "OAuth (as the app)", because Linear
refuses that scope for apps. Enter the personal API key as-is, without `Bearer`; that
prefix is only for OAuth access tokens. A signed webhook is registered
automatically for each accessible team. `issue_created`,
`issue_updated`, and `issue_comment_created` return the workspace, team, and
issue IDs; issue updates include previous values when Linear supplies them,
and new comments include `commentId` and `commentBody`.
The event ID is the [Linear delivery UUID](https://linear.app/developers/webhooks#payload).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
