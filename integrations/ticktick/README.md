# Ticktick

Create, read, update, complete, and delete tasks and subtasks. Manage projects (task lists) and organize tasks with due dates, priorities, tags, reminders, and recurrence rules. Search tasks, retrieve completed tasks, move tasks between lists, and create or update tasks in bulk. Delete tasks individually or through a batch request. Retrieve project details with associated tasks and access user profile information.

## Events

Connect with OAuth, enable `task_activity`, and choose a project ID from
`list_projects`. `task_completed` checks for new completions approximately
every 15 minutes. A typical output is
`{"taskId":"69a850f8b9061f374d54a046","projectId":"69a850f41c20d2030e148fdf","title":"update","completedAt":"2026-03-04T23:58:20.000Z"}`.
The project ID, task ID, and completion time identify each observed event.
See [List Completed Tasks](https://developer.ticktick.com/docs/openapi.md) and
the [integration specification](./docs/SPEC.md#events) for limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
