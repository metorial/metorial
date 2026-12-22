# OpsGenie Specification

## Overview

OpsGenie (by Atlassian) is an incident management and alerting platform that routes alerts to the right on-call responders using schedules, escalation policies, and routing rules. Through its API, you can create alerts and configure users, on-call schedules, and teams for third-party applications. Note: Atlassian has announced the end of support for Opsgenie and will discontinue new sales; owners can migrate to Jira Service Management or Compass.

## Authentication

OpsGenie uses API key-based authentication. Authentication is mandatory for all REST API requests. Two methods are supported: `Authorization: GenieKey $apiKey` or `Authorization: Basic base64(:$apiKey)`.

There are two types of API keys:

1. **Integration API Keys**: API keys are available within integration pages. Use these keys to receive integration requests and make API requests. Team integration keys can only be used for alerts/incidents of the specific team, whereas global integration keys can be used for all API requests including account-based configurations.

2. **Account-level API Keys**: API keys can also be created separately for global configuration requests, not tied to any integration, managed from the API Key Management tab in Settings. Account owners and global admins can generate these keys with different access rights. They can be used for configuration requests, some Alert API requests like Get Alert and List Alerts, and Incident API requests. However, Create Alert, Acknowledge Alert, Close Alert, and Add Note to Alert are blocked for these keys.

Access rights for account-level API keys include: Read (alerts, incidents, configurations), Create/Update (configurations and incidents), Delete (alerts, incidents, configurations), and Configuration Access (whether the key can access configurations).

**Base URLs:**

- US instance: `https://api.opsgenie.com`
- EU instance: `https://api.eu.opsgenie.com`

## Features

### Alert Management

Create, retrieve, update, close, acknowledge, and delete alerts, and read alert notes and activity logs. Alert creation, deletion, and action requests are processed asynchronously, and request IDs can be checked for final status and alert IDs. Alerts support rich metadata including message, description, priority (P1–P5), responders (teams, users, escalations, schedules), tags, custom actions, visibility controls, and custom key-value details. Additional alert actions include snoozing, assigning ownership, adding notes, and adding tags.

### Incident Management

The Incident API is only available to Standard and Enterprise plans. Create and manage incidents with responders, priority levels, tags, impacted services, status page entries, and stakeholder notifications. Incident create, delete, close, resolve, and note requests are asynchronous and can be checked by request ID. Incidents can be resolved, closed, reopened, retrieved, re-prioritized, tagged, and assigned additional responders.

### On-Call Schedule Management

Create, update, and delete schedules programmatically. Quickly adapt on-call personnel based on shifts or role changes. Schedules support rotations (hourly, daily, weekly, with optional time restrictions) with multiple participants, and overrides for temporary coverage changes. Overrides can be created, listed, retrieved, updated, and deleted. You can also query who is currently on-call and who is next on-call for a given schedule.

### Escalation Policy Management

Create and manage escalation policies that define the order and timing of notifications when alerts are not acknowledged. Escalations are used to notify responders according to a given order. After an escalation is added as a responder to an alert, the escalation rules notify responders when the specified time is over and the state of the alert meets the specified conditions. Policies support repeat configurations with customizable intervals.

### Team Management

Create and manage teams, including team members, roles, and team-level routing rules. Teams serve as the organizational unit for on-call schedules, escalation policies, and alert routing.

### User Management

Create, retrieve, update, and delete users. Manage user contact methods, notification rules, and notification rule steps. Users can be assigned roles (Owner, Admin, User, Stakeholder) and configured with timezone, locale, and address details.

### Service Management

The Service API is only available to Standard and Enterprise plans. Create, update, delete, and list services associated with teams, including tags and descriptions.

### Deferred Admin Surfaces

Opsgenie also documents integration management, contacts, notification rules, forwarding rules, reporting, heartbeats, and maintenance windows. Those surfaces are intentionally not exposed here because they are admin-heavy, account-policy-sensitive, or lower-frequency than the practical incident response and on-call workflows covered by the tools.

## Events

Enable the `alert_created` callback in the `alert_events` group with an API key that has read access to [account information](https://docs.opsgenie.com/docs/account-api) (configuration access) and [List Alerts](https://docs.opsgenie.com/docs/alert-api#list-alerts). Select the account's US or EU region. No webhook configuration is needed.

The `alert.created` event represents the creation of a new alert record. Example output:

```json
{
  "alertId": "70413a06-38d6-4c85-92b8-5ebc900d42e2",
  "createdAt": "2017-03-21T20:32:52.353Z",
  "message": "Our servers are in danger",
  "alias": "event_573",
  "priority": "P4"
}
```

The stable event ID uses the region, account, and provider alert ID. Repeated occurrences of the same alert and later status changes do not emit events; message and priority reflect when the alert was read. The first check establishes a starting point without replaying older alerts. Each subsequent check uses [creation-time search ranges](https://support.atlassian.com/opsgenie/docs/search-queries-for-alerts/) at a 15-minute minimum interval and leaves a five-minute indexing delay. Unread ranges resume on later checks; if a single millisecond fills an entire page, the check reports an error instead of skipping that range. Deleted, expired, or late-indexed alerts may be missed, and recovery after an outage is limited to alerts still visible in the account's search results.
