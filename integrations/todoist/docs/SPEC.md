# Todoist API Specification

## Overview

Todoist is a task management application that allows users to organize tasks into projects, assign labels, set due dates and deadlines, add comments, create filters, and collaborate with others. It provides both a REST-style API and a Sync endpoint for efficient data synchronization, along with workspace support for team collaboration.

## Authentication

Todoist supports two authentication methods:

### Personal API Token (Bearer Token)

Users can obtain a personal API token from the integrations settings in their Todoist account. Authorized calls require an `Authorization: Bearer $token` header.

### OAuth 2.0

The following items are needed: Client ID, Client Secret, and Redirect URL. These can be found in the Todoist App Management Console.

**OAuth Flow:**

1. **Authorization Request:** Redirect users to `https://app.todoist.com/oauth/authorize` with `client_id`, `scope`, and `state` parameters.
2. **Redirect:** Upon granting access, the user is redirected to your configured redirect URL with a `code` and `state` parameter.
3. **Token Exchange:** Exchange the authorization code for an access token by sending a POST request to `https://api.todoist.com/oauth/access_token` with `client_id`, `client_secret`, and `code`.

The response returns `access_token` and `token_type: "Bearer"`. Newly created OAuth applications also return `refresh_token` and an `expires_in` value of 3600 seconds. Refresh uses `POST /oauth/access_token` with `grant_type=refresh_token`, the current refresh token, and client credentials. Persist the rotated refresh token; if a grace-window retry omits it, preserve the prior value. Legacy applications without refresh tokens return a long-lived access token and a 10-year compatibility expiry; these connections remain usable without scheduled refresh.

The integration requests `data:read_write`, `data:delete`, and `project:delete`. The read/write scope includes `task:add` and `data:read`; `backups:read` is not requested because no backup tools are exposed.

**Available Scopes:**

| Scope             | Description                                                 |
| ----------------- | ----------------------------------------------------------- |
| `task:add`        | Add new tasks only                                          |
| `data:read`       | Read-only access to tasks, projects, labels, and filters    |
| `data:read_write` | Read and write access (includes `task:add` and `data:read`) |
| `data:delete`     | Delete tasks, labels, and filters                           |
| `project:delete`  | Delete projects                                             |
| `backups:read`    | List backups bypassing MFA requirements                     |

**Token Revocation:** Access tokens can be revoked via `DELETE /api/v1/access_tokens` (passing `client_id`, `client_secret`, and `access_token`) or via the RFC 7009-compliant endpoint `POST /api/v1/revoke`.

## Features

### Task Management

Create, read, update, delete, complete, uncomplete, and reopen tasks. Tasks support rich content (markdown), descriptions, due dates (full-day, floating time, or fixed timezone), deadlines, priorities (1–4), labels, durations, and recurring schedules. Tasks can be organized as sub-tasks via parent-child relationships. A **Quick Add** feature allows creating tasks using natural language parsing (e.g., "Buy milk tomorrow at 10am #Shopping @errands p1").

- Tasks can be assigned to collaborators in shared projects.
- Tasks can be filtered using Todoist's powerful filter query syntax.
- Completed tasks can be retrieved by completion date or by due date within configurable date ranges.

### Project Management

Create, read, update, delete, archive, and unarchive projects. Projects support nesting (sub-projects), color customization, and multiple view styles (list, board, calendar). Projects can be shared with collaborators and moved between personal space and workspaces.

- Projects can be searched by name.
- Project templates can be exported and imported (as CSV files or via URL).

### Sections

Create, read, update, delete, archive, and unarchive sections within projects. Sections help organize tasks into groups within a project and can be reordered.

### Labels

Create, read, update, and delete personal labels. Labels can be applied to tasks across projects. Shared labels (created by collaborators) appear on shared tasks and can be renamed or removed in bulk.

- Labels can be searched by name.

### Comments

Add, read, update, and delete comments on both tasks and projects. Comments support markdown formatting and file attachments. Users can be mentioned/notified via `uids_to_notify`. Comments support emoji reactions.

### Filters

Create, read, update, and delete saved filter views using Todoist's query language (e.g., "priority 1 & today"). Workspace filters are also available for team use on Business plans.

- Some features (filters, reminders, etc.) are limited based on the user's subscription plan.

### Reminders

Create, update, and delete reminders on tasks. Three types are supported: **relative** (minutes before due date), **absolute** (specific date/time), and **location-based** (triggered on entering or leaving a geographic area).

- Reminders require a paid plan.

### Sharing & Collaboration

Share projects with other users by email. Manage collaborators (add, remove, change roles). Accept or reject project invitations. In workspace projects, granular roles are available: Creator, Admin, Read/Write, Edit Only, Complete Only.

### Workspaces (Teams)

Create, update, and delete workspaces for team collaboration. Manage workspace members and their roles (Admin, Member, Guest). Invite users via email or link. Move projects between personal space and workspaces. Workspace-specific features include folders, workspace filters, domain-based auto-join, and configurable default collaborators.

### User & Productivity

Retrieve and update user profile settings (timezone, date/time format, language, start page, etc.). View productivity statistics including completed task counts, karma score, and daily/weekly streaks. Configure karma goals and vacation mode.

### Activity Log

View a log of all changes across projects, tasks, and comments. Supports filtering by object type, event type, user, workspace, and date range.

- Activity log retention depends on the user's plan.

### File Uploads

Upload files for use as attachments in comments. Supports images (with auto-generated thumbnails) and audio files.

### Backups

Retrieve daily automatic backup archives of user data (available on paid plans).

### Email Integration

Generate email addresses that forward to specific projects or tasks, allowing task/comment creation via email.

## Events

The official Todoist API does support webhooks. You can subscribe to event types to receive real-time notifications for user events.

Webhooks are activated when a user completes the OAuth flow for an app that declares the webhook. Webhook configuration (callback URL and subscribed events) is set in the Todoist App Management Console, not via API. Webhook URLs must use HTTPS and cannot specify ports.

Webhook requests include headers like User-Agent, X-Todoist-Hmac-SHA256 for verification, and X-Todoist-Delivery-ID for uniqueness. The HMAC is generated using the app's `client_secret`.

### Task Events

Enable `task_events` and complete setup with the OAuth app's Client ID and
Client Secret before setting the generated HTTPS URL in the App Management
Console. The connection must authorize the same OAuth app; reconnect OAuth
connections created before this feature. Personal API tokens work for tools
but do not activate webhook delivery.

The supported keys are `task_created`, `task_updated`, `task_deleted`,
`task_completed`, and `task_reopened`, corresponding to `item:added`,
`item:updated`, `item:deleted`, `item:completed`, and `item:uncompleted`.
Example output: `{"taskId":"6XR4GqQQCW6Gv9h4","projectId":"6XR4H993xv8H5qCR","userId":"2671355","occurredAt":"2025-02-10T10:39:38.000000Z","task":{"id":"6XR4GqQQCW6Gv9h4","project_id":"6XR4H993xv8H5qCR","content":"Buy Milk"}}`.

The app's signature authenticates the body; `userId` is the notification
recipient, not necessarily the collaborator who made the change. Retries reuse
the delivery ID. Todoist retries at 15-minute intervals up to three times;
deliveries more than 90 minutes old or five minutes in the future are not
emitted. The other webhook families below are listed for reference, but this
integration subscribes to task events only. See the [provider webhook reference](https://developer.todoist.com/api/v1/#tag/Webhooks).

### Project Events

Notifications when projects are created, updated, deleted, archived, or unarchived.

- Events: `project:added`, `project:updated`, `project:deleted`, `project:archived`, `project:unarchived`

### Comment Events

Notifications when comments (on tasks or projects) are created, updated, or deleted.

- Events: `note:added`, `note:updated`, `note:deleted`

### Section Events

Notifications when sections are created, updated, deleted, archived, or unarchived.

- Events: `section:added`, `section:updated`, `section:deleted`, `section:archived`, `section:unarchived`

### Label Events

Notifications when labels are created, updated, or deleted.

- Events: `label:added`, `label:updated`, `label:deleted`

### Filter Events

Notifications when filters are created, updated, or deleted.

- Events: `filter:added`, `filter:updated`, `filter:deleted`

### Reminder Events

Notification when a reminder fires.

- Events: `reminder:fired`


## Implemented API contracts

- Active tasks, projects, sections, labels, comments, and collaborators use cursor pagination and return `results` plus `next_cursor`; existing list tools collect all pages.
- Task filter expressions use `GET /api/v1/tasks/filter?query=...`. Project, section, label, and ID constraints supplied together with a filter expression are applied to the filtered results.
- Task moves use `POST /api/v1/tasks/{task_id}/move`, with exactly one destination enforced by the tool.
- Completed history uses `GET /api/v1/tasks/completed/by_completion_date`, required RFC 3339 `since`/`until` values, a maximum three-month window, and the `items` response array. `get_completed_tasks` returns one page and a continuation cursor.
- Saved filter operations use `POST /api/v1/sync` with the `filters` resource and `filter_add`, `filter_update`, or `filter_delete` commands. Command success is checked in `sync_status`; new filter IDs come from `temp_id_mapping`.
- Identity uses `GET /api/v1/user`; returned fields are explicitly selected so the provider's user token cannot appear in tool output. Authentication profile names use `full_name`.
- Productivity uses `GET /api/v1/tasks/completed/stats`; weekly records use `from`/`to`, and streaks and karma settings are under `goals`.
- Current task responses use `checked`, `added_at`, `responsible_uid`, `assigned_by_uid`, and `child_order`. Section order uses `section_order`; comments use `file_attachment`. Known comment targets are retained from list/create input because the current comment view omits those IDs.

For compatibility, existing numeric label order fields return 0 when the provider reports no explicit order. Existing string timestamp fields return an empty string when the provider returns no timestamp. Existing comment-count fields remain numeric and return zero when the current API does not provide a count; they should not be treated as an authoritative count. Project URLs use the documented `todoist://project?id=...` scheme when the provider omits a web URL; task URLs use the documented `https://app.todoist.com/app/task/<id>` format.

Saved-filter availability and maximum counts depend on the account plan. Weekly productivity history is available on Pro and Business plans. Provider capabilities described elsewhere in this specification are not all exposed by this integration; no live provider verification was performed in this refresh.

Source: [Official Todoist API v1 documentation](https://developer.todoist.com/api/v1/).
