# Toggl Track integration

Connect with a Toggl Track API token from My Profile. Requests use HTTP Basic authentication with the token as the username and `api_token` as the password. Account identity and the default workspace are discovered through `/api/v9/me`. Use `get_workspace` without an ID to discover available workspaces, and pass the chosen workspace ID to workspace operations when needed.

The integration supports time-entry creation, lookup, updates, deletion, current-timer inspection and stopping; project, client, tag and task management; workspace discovery and member listing; and summary or detailed reports. `get_project` and `get_client` retrieve individual resource details. Tasks and some billing or reporting capabilities depend on the account plan and permissions.

Detailed reports return one page plus `nextId` and `nextRowNumber` when supplied by the provider. Pass these values as `firstId` and `firstRowNumber` with the same date range and filters to continue. `rawReport` preserves the provider response; `totalSeconds` is null when a total in seconds is not supplied. Reports do not export files.

## Events

Enable `time_entry_changed` on an API-token connection. The `time_entry_changes`
group polls only that user's [time entries](https://engineering.toggl.com/docs/track/api/time_entries/)
with `since` every 15 minutes. No workspace selection or webhook setup is needed.
Toggl Track [webhooks require a PING validation code](https://engineering.toggl.com/docs/webhooks_start/url_endpoint_validation/)
from a request to the new endpoint before subscriptions send real events.

The first poll establishes the starting point; subsequent polls overlap by
five minutes. A response at the [1,000-entry limit](https://engineering.toggl.com/docs/track/tracking/#time-entry-history)
is potentially incomplete. The endpoint provides no pagination or upper
modification-time bound: `before`, `start_date` and `end_date` filter when
work started, not when it was edited. The trigger records a coverage-gap
warning, discards the incomplete batch and resumes tracking from the current
poll time. Revisions in the incomplete window may be missed. Polling
observes current revisions, so intermediate edits can be coalesced. The
upstream `since` response can include deleted records; the trigger does not
infer a separate deletion from optional or missing fields.

Event type `time_entry.changed` uses `ownerId:entryId:updatedAt` as its ID.
Example output:

```json
{
  "ownerId": 12,
  "entryId": 45,
  "workspaceId": 67,
  "projectId": 89,
  "taskId": null,
  "description": "Planning",
  "durationSeconds": 3600,
  "startedAt": "2026-05-03T10:00:00Z",
  "stoppedAt": "2026-05-03T11:00:00Z",
  "updatedAt": "2026-05-04T00:14:00.123456Z"
}
```

## API references

- [Authentication](https://engineering.toggl.com/docs/authentication/)
- [Account and workspace discovery](https://engineering.toggl.com/docs/track/api/me/)
- [Time entries](https://engineering.toggl.com/docs/track/api/time_entries/)
- [Projects](https://engineering.toggl.com/docs/track/api/projects/)
- [Clients](https://engineering.toggl.com/docs/track/api/clients/)
- [Tags](https://engineering.toggl.com/docs/track/api/tags/)
- [Tasks](https://engineering.toggl.com/docs/track/api/tasks/)
- [Workspaces and members](https://engineering.toggl.com/docs/track/api/workspaces/)
- [Summary reports](https://engineering.toggl.com/docs/track/reports/summary_reports/)
- [Detailed reports](https://engineering.toggl.com/docs/track/reports/detailed_reports/)
