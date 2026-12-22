# Timely Integration

## Overview

Timely is an AI-powered automatic time tracking application for teams, focused on project-based work for consultancies, agencies, and software companies. It helps teams stay connected and report accurately across client, project and employee hours. The API (v1.1) allows programmatic management of time entries, projects, clients, users, teams, labels, reports, tasks/forecasts, and webhooks.

## Authentication

Timely supports **OAuth 2.0** using the Authorization Code grant type. The integration uses OAuth 2.0.

### Setup

1. To begin setup, please ensure you are an admin level user on the workspace.
2. Create an OAuth Application (only available to the Admin User) at `https://app.timelyapp.com/:account_id/oauth_applications`. Enter your application name and redirect URL.
3. Take note of your **Client ID** and **Client Secret**.

### OAuth 2.0 Flow

**Authorization endpoint:** `https://api.timelyapp.com/1.1/oauth/authorize`

Required parameters:

- `response_type`: `code`
- `redirect_uri`: Your application's callback URL
- `client_id`: Your application ID

If the user accepts your request, Timely will redirect back with the code parameter, which you need to use to get the token.

**Token endpoint:** `https://api.timelyapp.com/1.1/oauth/token`

Required parameters:

- `redirect_uri`: Your application's callback URL
- `code`: The authorization code received
- `client_id`: Your application ID
- `client_secret`: Your application secret
- `grant_type`: `authorization_code`

The response includes an `access_token`, and may include a `refresh_token` and an `expires_in` duration. Expiry is persisted when supplied; refresh preserves the previous refresh token when the provider omits a replacement. All API requests must include the access token in the `Authorization: Bearer <token>` header.

**Base URL:** `https://api.timelyapp.com/1.1`

All resource endpoints are scoped under an `account_id`, e.g., `/1.1/:account_id/projects`. The documented `manage` scope grants resource access, bounded by the user's workspace role.

**Note:** For security and privacy purposes, Memory is a private API so you won't be able to make calls to retrieve memories or post information to your timeline.

## Features

### Account Management

Retrieve account details including plan info, currency, capacity settings, and feature flags. A single user can belong to multiple accounts (workspaces).

### Time Entry Management (Events)

Create, read, update, and delete time entries (called "events" in Timely). Supports:

- Logging time for yourself or other users (permission-dependent).
- Specifying hours, minutes, date, project, notes, labels, hourly rate, and time range (from/to).
- Starting and stopping timers on events for real-time tracking.
- Marking events as billed/unbilled and billable/non-billable.
- Bulk create, update, and delete operations.
- Filtering events by date range, project, or user.

### Project Management

Create, read, update, and delete projects with configurable:

- Client assignment, color, description, and billable status.
- Hourly rate (project-level or user-level rates).
- Budget (amount and type), including recurring budgets with configurable intervals.
- User assignments with individual hour rates.
- Label/tag restrictions (all, none, or custom selection with required/optional flags).
- Team assignments.

### Client Management

Create, read, update, and archive clients. Clients represent the companies you work for. Each client has a name, color, and optional external ID for cross-referencing with external systems.

### Labels (Tags)

Create, read, update, and delete labels used to classify work on time entries. Labels support:

- Hierarchical structure (parent/child relationships).
- Custom emoji.
- Active/archived state.

### Task Planning (Forecasts)

Create, read, update, and delete forecasts (tasks) for planning upcoming work. Configure:

- Date range (from/to), estimated time, assigned users, project, and labels.
- Track completion status and compare planned vs. logged time.

### Team Management

Create, read, update, and delete teams. Assign users with lead/member roles. Teams can be associated with projects.

### User Management

Invite, update, and remove users from an account. Configure:

- Role (Admin, Manager, Employee, Team Lead) with different permission levels.
- Weekly capacity and work days.
- Project assignments with individual hour rates.
- Internal hour rates and visibility settings.

### Day Locking

Lock or unlock specific dates for specific users to prevent accidental changes or unauthorized edits to time records for those days.

### Reporting

Generate reports filtered by date range, users, projects, labels, and teams. Reports can be grouped by clients, users, labels, days, and teams. Includes metrics for duration, cost, billed/unbilled breakdown, internal cost, profit, and profitability.

- XLS, CSV, and PDF exports are only available via the web UI, not the API.

### Permissions

Retrieve permission details for the current user or a specific user, showing which resources they can create, read, update, or delete.

### Activity Feed

Retrieve a log of activities on the account such as logged hours, archived projects, and budget progress notifications.

## Events

Enable `project_created` (`project.created`) and select a workspace you can read. The `projects` group uses the existing OAuth `manage` scope, discovers workspace choices with `GET /1.1/accounts`, and polls [Timely's List Projects endpoint](https://developer.timely.com/) (`GET /1.1/{account_id}/projects`, `listProjects`) every 15 minutes. It narrows the poll with `updated_after`, includes active and archived projects the connection can read, and uses `created_at` to select creations in the preceding hour, including on the first scan.

The event and deduplication ID is `accountId:projectId:created`. Example output from the API reference's Project Details response:

`{"accountId":1,"projectId":1,"name":"Project 1","active":true,"createdAt":"2024-01-01T00:00:00.000Z","updatedAt":"2024-01-01T00:00:00.000Z","externalId":null,"status":"active","createdFrom":"Web"}`.

Each scan reads at most four pages of 50 candidates. Dense activity, changes during offset pagination, projects deleted before a scan, or outages beyond the lookback can result in missed creations. The trigger does not report edits or deletions.

### Provider webhooks (not used by this trigger)

The [Timely API reference](https://developer.timely.com/) shows a `createWebhook` request wrapped in `webhook` and a `201` response containing the webhook record, with `custom_headers: {}` in the example. The [Handbook's project creation receipt](https://www.timely.com/cdn/help-center/tips-tricks-webhooks-body.png) shows an `event` and `payload` body without headers. The public examples do not show the signature encoding, delivery of a configured identity header, or a signed delivery timestamp. Polling does not create webhook subscriptions or require a callback URL, signing secret, or webhook-management permission. Timely's webhook catalog includes:

### Forecasts (Tasks)

- `forecasts:created` — A new task/forecast is created.
- `forecasts:updated` — An existing task/forecast is updated.
- `forecasts:deleted` — A task/forecast is deleted.

### Hours (Time Entries)

- `hours:created` — A new time entry is logged.
- `hours:updated` — An existing time entry is modified.
- `hours:deleted` — A time entry is deleted.

### Labels (Tags)

- `labels:created` — A new label is created.
- `labels:updated` — An existing label is modified.
- `labels:deleted` — A label is deleted.

### Projects

- `projects:created` — A new project is created.
- `projects:updated` — An existing project is modified.
- `projects:deleted` — A project is deleted.

## Workspace Selection And Current Tools

Call `list_accounts` to discover authorized workspace IDs, then provide `accountId` to workspace tools. Connections with one workspace can omit this field. Previously saved workspace configuration remains a fallback for existing connections. `get_current_user` retrieves the authenticated user in the chosen workspace, and `get_time_entry` retrieves an entry by its ID.

Time-entry tools use `/1.1/{account_id}/hours`, and timer actions use `PUT /hours/{id}/start` or `/stop`. Creating time entries requires a project. Duration inputs use either hours/minutes or a complete from/to range. Reports keep the public `upto` input and send it as the provider's `until` filter.

Forecast creation requires `title` and start/end dates (`from`/`to`, or `day` for a single-day task). Estimates are combined into total minutes. Forecast updates use `PATCH`; listing uses page/perPage, with limit/offset retained as a compatibility option for the first 5000 records. Do not mix the two pagination forms.

The current API reference contains inconsistent request/response descriptions for legacy project label flags. Existing field types and legacy payloads are retained pending provider confirmation. Account discovery is documented in the API introduction; the existing account-detail operation is retained because omission from the OpenAPI operation list does not establish removal.

Official reference: https://developer.timely.com/
