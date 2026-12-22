# <img src="https://provider-logos.metorial-cdn.com/opsgenie.png" height="20"> Opsgenie

Create, manage, and resolve alerts and incidents with priority levels, responders, and rich metadata. Track asynchronous alert and incident request status. Configure on-call schedules with rotations and temporary overrides, and query who is currently on-call. Define escalation policies to notify responders in order when alerts go unacknowledged. Manage teams, users, and services.

## Alert events

Enable the **Alert Created** callback on your Opsgenie connection. Select the account's US or EU region and use an API key with read access to [account information](https://docs.opsgenie.com/docs/account-api) (configuration access) and [List Alerts](https://docs.opsgenie.com/docs/alert-api#list-alerts). No webhook setup is required.

Example output:

```json
{
  "alertId": "70413a06-38d6-4c85-92b8-5ebc900d42e2",
  "createdAt": "2017-03-21T20:32:52.353Z",
  "message": "Our servers are in danger",
  "alias": "event_573",
  "priority": "P4"
}
```

Only alerts created after the first successful check are eligible. Checks run no more often than every 15 minutes, allow five minutes for indexing, and use the account, region, and alert ID for deduplication. Repeated occurrences of the same alert and later changes do not create events. Message and priority reflect when the alert was read. Alerts deleted, expired, or still unindexed when their range is read can be missed; very dense ranges can take multiple checks. See [alert search filters](https://support.atlassian.com/opsgenie/docs/search-queries-for-alerts/).

## Tools

### Alert Action

Perform an action on an existing alert: close, acknowledge, unacknowledge, snooze, assign ownership, escalate, add a note, add/remove tags, add a responder, add/remove custom details, run a custom action, or delete. All mutating actions are processed asynchronously.

### Create Alert

Create a new alert in OpsGenie. Alerts are processed asynchronously — the returned requestId can be used to track processing status. Supports setting priority, responders, tags, custom details, and more.

### Create Incident

Create a new incident in OpsGenie. Incidents are higher-severity events that may impact services and require coordinated response. Only available on Standard and Enterprise plans.

### Get Account

Retrieve information about the connected OpsGenie account, including its name, user count, and subscription plan. Useful to confirm which account the API key belongs to.

### Get Alert

Retrieve detailed information about a specific alert. Supports lookup by alert ID, tiny ID, or alias.

### Get Alert Request Status

Check the processing status of an asynchronous alert request, such as create, delete, acknowledge, close, snooze, assign, or tag updates.

### Get Incident

Retrieve detailed information about a specific incident. Only available on Standard and Enterprise plans.

### Get Incident Request Status

Check the processing status of an asynchronous incident request, such as create, delete, resolve, close, or add note.

### Get On-Call

Query who is currently on-call or who is next on-call for a specific schedule. Returns the on-call participants. Use "current" to see who is on call now, or "next" to see who will be on call next.

### Get Team

Retrieve detailed information about a specific team, including its members and their roles.

### Get User

Retrieve detailed information about a specific user, including their role, timezone, and optionally their teams, schedules, and escalation policies.

### Incident Action

Perform an action on an existing incident: close, resolve, reopen, delete, add a note, add a responder, add/remove tags, or change priority. All actions are processed asynchronously. Only available on Standard and Enterprise plans.

### List Alert Logs

List the activity log of an alert: creation, notifications, acknowledgements, assignments, escalations, and other state changes. Useful for reconstructing an alert timeline. Supports cursor pagination.

### List Alert Notes

List the notes added to an alert, such as responder updates and investigation findings. Supports cursor pagination.

### List Alerts

List and search alerts in OpsGenie. Supports filtering by query, pagination, and sorting. Use the query parameter with OpsGenie alert search syntax (e.g., `status: open`, `tag: critical`, `priority: P1`, `status: open AND acknowledged: false`).

### List Escalations

List all escalation policies in the account. Returns each policy with its rules and repeat configuration.

### List Incidents

List and search incidents in OpsGenie. Supports filtering by query, pagination, and sorting. Only available on Standard and Enterprise plans.

### List Schedules

List all on-call schedules. Optionally expand to include rotation details.

### List Services

List services in the OpsGenie account. Supports filtering, pagination, and sorting. Only available on Standard and Enterprise plans.

### List Teams

List all teams in the OpsGenie account. Returns team IDs, names, and descriptions. Use get_team for members.

### List Users

List users in the OpsGenie account. Supports filtering, pagination, and sorting.

### Manage Escalation

Create, update, or delete an escalation policy. Escalation policies define the order and timing of notifications when alerts are not acknowledged. Rules specify conditions, delays, and recipients.

### Manage Schedule

Create, update, or delete an on-call schedule. When creating, provide a name and optionally rotations and timezone. When updating, provide the schedule identifier and fields to change. When deleting, provide the identifier with the delete action.

### Manage Schedule Override

Create, get, update, delete, or list temporary on-call overrides for an Opsgenie schedule.

### Manage Service

Create, update, or delete a service. Services represent business services impacted by incidents. Only available on Standard and Enterprise plans.

### Manage Team

Create, update, or delete a team, or add/remove a single team member. Teams are the organizational unit for on-call schedules, escalation policies, and alert routing. When updating members, note that the members list replaces the entire existing list.

### Manage User

Create, update, or delete a user. When creating, provide username (email), full name, and role. When updating, provide the user identifier and the fields to change.

### Update Alert

Update properties of an existing alert. Can update the message, description, and priority. Each field is updated independently — only provide the fields you want to change.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
