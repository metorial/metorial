# <img src="logo.png" height="20"> Bugherd

Track bugs and manage visual website feedback. Create, update, and organize tasks on Kanban-style project boards with custom columns. Manage projects linked to website URLs, add team members and guest clients, and configure project settings. Create and filter tasks by status, priority, tags, assignee, and date ranges. Add comments to tasks (public or private), add and manage file attachments by URL, and move tasks between projects. Find tasks by their project-scoped number. Page through project and user lists. List users, view their assigned tasks across projects, and read organization details.

## Events

Enable `task_created` or `task_updated` with the BugHerd organization API key.
Choose a project in setup, or use `list_projects` to find its ID. Events are read from the
[task list API](https://docs.bugherd.com/api) every 15 minutes; the output
includes the task and project IDs, task-board number, status, and timestamps.
For example: `{"taskId":98765,"projectId":1000,"taskNumber":42,"status":"doing","createdAt":"2026-12-21T18:00:00Z","updatedAt":"2026-12-21T18:10:00Z"}`.
The task ID identifies a creation; updates also use its modification time.
Polling does not replay history before activation or every intermediate edit.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
