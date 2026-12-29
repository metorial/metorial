# <img src="https://provider-logos.metorial-cdn.com/asana.png" height="20"> Asana

Create, read, update, and delete tasks, projects, portfolios, and goals in Asana workspaces. Manage task assignments, due dates, subtasks, dependencies, tags, custom fields, attachments, and comments. Organize work with sections, project templates, and portfolios. Search tasks across workspaces, track time entries, and manage team memberships.

## Tools

### Create Project

Create a new project in a workspace. Supports setting name, notes, layout, dates, team, color, and privacy.

### Create Task

Create a new task in a project or workspace. Supports setting name, notes, assignee, dates, project/section placement, tags, followers, parent task, and custom field values.

### Delete Project

Permanently delete a project. This action cannot be undone.

### Delete Section

Delete an empty project section. Asana does not allow deleting the last remaining section.

### Delete Task

Permanently delete a task. This action cannot be undone.

### Get Project

Retrieve full details for a project including members, followers, custom fields, and settings.

### Get Task

Retrieve full details for a task including assignee, dates, notes (with HTML), subtask count, projects, tags, followers, custom fields, dependencies, and dependents.

### List Goals

List goals in a workspace, optionally filtered by team or portfolio. Provides visibility into organizational objectives and their statuses.

### List Projects

List projects in a workspace, optionally filtered by team or archived status. Returns project summaries including dates, owner, and status.

### List Subtasks

List all subtasks of a given task.

### List Tasks

List tasks filtered by project, section, or assignee. At least one filter must be provided. When filtering by assignee, a workspace GID is also required.

### List Teams

List all teams in an organization workspace.

### List Time Tracking Entries

List Asana time tracking entries for a task, or retrieve one entry by GID.

### List Users

List users in a workspace. Returns user GIDs and names for referencing in other tools.

### List Workspaces

List all workspaces accessible to the authenticated user. Use this to discover available workspace GIDs needed by other tools.

### List Comments

List stories (comments and activity) on a task. Returns the full activity feed including comments, status changes, and system updates.

### List Portfolios

List portfolios in a workspace owned by a specific user. Portfolios are collections of projects used for tracking at a higher level.

### List Sections

List all sections in a project. Sections are used to organize tasks within a project.

### List Tags

List all tags in a workspace.

### Manage Attachments

List, inspect, attach, upload, or delete Asana attachments on tasks, projects, and project briefs. File bytes are accepted only as input for uploads; downloaded file contents are not returned inline.

### Manage Custom Fields

List, inspect, create, update, and maintain Asana custom field metadata for a workspace.

### Manage Project Templates

List, inspect, and instantiate Asana project templates.

### Search Tasks

Search for tasks in a workspace using various filters like text, assignee, projects, tags, completion status, and date ranges. Supports full-text search across task names and descriptions.

### Typeahead Search

Search Asana workspace objects with the low-latency typeahead endpoint. Use this to discover project, project template, portfolio, tag, task, user, or custom field GIDs for other tools.

### Update Section

Rename an existing project section.

### Update Project

Update an existing project's name, notes, dates, color, layout, archived status, or privacy setting.

### Update Task

Update an existing task's properties. Supports updating name, notes, assignee, dates, completion status, custom fields, and managing dependencies, projects, tags, followers, and parent.

## Project task events

Connect with a personal access token that can read the project, find the ID
with List Projects, then enable Task Added to Project, Task Removed from
Project, or Project Task Changed. The standard scoped OAuth connection does
not grant the [Events API](https://developers.asana.com/reference/getevents).

Example change: `{"projectId":"12345","workspaceId":"12346","taskId":"12348","actorId":"12347","change":{"field":"assignee","action":"changed"}}`.
Event IDs are stable for retries of the same stream page. Polling begins
without historical backfill and reads up to 100 changes every 15 minutes.
Asana can omit events or expire its sync token within 24 hours. After an
expiry the trigger resumes from now, and events missed in between are not recovered.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
