# Project Bubble API Specification

## Overview

Project Bubble (now known as ProProfs Project) is a project management and collaboration platform designed for small to mid-sized teams. It provides a visual interface for managing projects, tasks, time tracking, file sharing, and team collaboration. It offers a RESTful API (v2) that returns responses in JSON format, with support for CSV and HTML output.

The existing connector targets Project Bubble. Its public registration remains named Bubble Plan for compatibility, while [Bubble Plan](https://bubbleplan.net/) is a separate product whose API is not implemented here. [Project Bubble's login page](https://projectbubble.com/login) is branded ProProfs Project, and the [official API overview](https://help.proprofsproject.com/api-for-developers) documents the existing `api.projectbubble.com/v2` host.

## Authentication

Project Bubble uses API key authentication. To authenticate, you need your API key (found on the My Account page) and your account domain. Both must be sent as HTTP headers with every request.

New connections provide both values during authentication. Tools use the domain saved with authentication and fall back to the legacy configured domain for existing connections. The legacy configuration value survives configuration parsing.

Required headers:

- `key`: Your API key from the My Account page
- `domain`: Your Project Bubble domain (e.g., `mydomain.projectbubble.com`)

The base URL for all API requests is `https://api.projectbubble.com/v2/`.

Example:

```
curl -H "key:YOUR_API_KEY" -H "domain: mydomain.projectbubble.com" https://api.projectbubble.com/v2/user
```

There is no OAuth or token-based authentication; the API key and domain header combination is the only supported method.

## Features

### Company & User Management

Retrieve company details, users, and teams. Allows reading organizational data including company settings, user profiles, and team membership.

`who_am_i` reads `/user` to identify the user connected by the API key.

### Project Management

Create and manage projects. Projects serve as the top-level container for organizing tasks, files, and collaboration.

### Task Management

Full task lifecycle management including task lists, subtasks. Tasks can be created, updated, retrieved, and organized within projects. Subtasks allow for breaking work into smaller units.

- Tasks and subtasks can be marked as completed.

### Time Tracking

Track time, budget, and resources. Time entries can be managed via the API, allowing logging and retrieval of time spent on tasks.

`delete_time_entry` deletes a discovered entry through `DELETE /time_entries/{entry_id}`. Numeric response strings such as `seconds` are normalized to numeric tool outputs.

### Comments

Create, retrieve, and delete comments. Comments facilitate collaboration on tasks and projects.

### File Management

Share and manage files within projects. The Files API enables access to files attached to projects.

### Calendar Events

Manage calendar events. The Events API allows reading and managing calendar events within Project Bubble.

### Client Management

Manage client records and contacts. Clients can be associated with projects, and contact information can be managed through dedicated API resources.

`create_client` sends documented fields to `POST /clients` and returns the created client ID and name.

## Events

Enable `task_newly_observed` (`task_events`) or `project_newly_observed`
(`project_events`) with the existing key and account domain. The key must have
access to the [task](https://help.proprofsproject.com/tasks) or
[project](https://help.proprofsproject.com/projects) list, respectively.
These events mean a record was first seen after the initial scan, regardless
of who created it or when. For example, an older record with changed access
permissions can become newly observed. The mapped event types are
`task.newly_observed` and `project.newly_observed`. Example outputs:

```json
{"taskId":"1","taskName":"Create project specification","projectId":"35","creatorId":"1234","createdAt":"2014-11-13 15:50:55"}
```

```json
{"projectId":"1","projectName":"Project 1","clientId":"1","creatorId":"1234","createdAt":"2014-08-14 15:20:10"}
```

Each poll uses the resource ID to identify and deduplicate events within its
group. The first successful scan establishes a baseline without replay.
Every 15 minutes, each group reads up to five 200-record pages across the
previous, current, and next UTC calendar dates. `createdAt` is the provider's
unqualified creation time, not an observation time or an activation cutoff.
Runs that cannot finish do not update their baseline. These are best-effort
snapshot observers:
deletions before observation, offset paging changes, and outages longer
than the calendar window can cause missed events. The callback runtime must
persist poll state.

[Native notification hooks](https://help.proprofsproject.com/webhooks) are
user-key scoped and send an unsigned `resource_url`; the integration does
not register them. The other native event types are not exposed here.
[Calendar](https://help.proprofsproject.com/events),
[client](https://help.proprofsproject.com/clients-api), and
[subtask](https://help.proprofsproject.com/subtasks) lists lack a creation-time
filter; completion records are mutable snapshots rather than an occurrence
history, and the task completion example can return a zero timestamp.
