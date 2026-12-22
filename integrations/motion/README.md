# Motion

Create, update, delete, and list tasks with AI-powered auto-scheduling, priorities, deadlines, and assignees. Manage projects within workspaces, create recurring tasks with configurable frequency, and add comments to tasks for collaboration. Define and manage custom fields (text, number, date, select, checkbox, etc.) on tasks and projects. Retrieve user schedules that control when tasks can be auto-scheduled. List workspaces, workspace statuses, and users, and retrieve the current API-key owner directly. Use documented recurrence strings to create repeating tasks.

## Task events

Enable Task Events callbacks on a Motion API-key connection to receive `task_created` and `task_completed` notifications. These use [periodic task reads](https://docs.usemotion.com/api-reference/tasks/list/) across visible workspaces, so delivery is not immediate and a task deleted or reopened between reads can be missed.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
