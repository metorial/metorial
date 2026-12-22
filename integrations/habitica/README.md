# <img src="logo.png" height="20"> Habitica

Manage Habitica Habits, Dailies, To-Dos, and Rewards: create, retrieve, update, delete, and score tasks; manage checklist items; organize tasks with tags; and inspect your character profile and stats. Cast class skills, manage equipment and pets, send messages, manage available groups and challenges, and participate in quests. Retrieve game-content summaries and spell identifiers.

Authenticate with your Habitica User ID and API Token from Settings > Site Data (or Settings > API on mobile). The required application identifier belongs to the API Credentials connection and must use Habitica's `CreatorUserID-AppName` format with the tool creator's Habitica User ID. Existing connections keep using their saved application identifier until reconnected.

Habitica has retired public guild and Tavern features, and some legacy private group operations require special access or an active group plan. Availability and permissions are enforced by Habitica. Challenge listing uses zero-based pages of up to ten results. The integration does not expose webhook registration tools.

## Events

Enable `task_activity` on an API Credentials connection. `task_created` and
`task_updated` observe the personal task list approximately every 15 minutes.
An example event is
`{"taskId":"8a9d461b-f5eb-4a16-97d3-c03380c422a3","userId":"b0413351-405f-416f-8787-947ec1c85199","title":"15 minute break","taskType":"reward","occurredAt":"2017-01-07T17:52:09.121Z"}`.
The event type, task ID, and timestamp identify each observation.
See the [task reference](https://apidoc.habitica.com/#api-Task-GetUserTasks) and
[polling limits](./docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
