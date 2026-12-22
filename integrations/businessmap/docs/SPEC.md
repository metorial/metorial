# Businessmap API Specification

## Overview

Kanbanize (now rebranded as Businessmap) is a Kanban-based project management and workflow platform designed for enterprise agility. It consolidates Project Portfolio Management, Goals Management through OKRs, and Work Management into one platform. The API (V2) provides programmatic access to nearly all features available in the UI, including managing workspaces, boards, cards, workflows, and users.

## Authentication

Businessmap uses **API key** authentication.

- To generate an API key, go to your account, click on the user dropdown menu at the top right corner of your Kanbanize account and select "API".
- The API key is passed as a custom HTTP header named `apikey` in every request.
- The base URL is tenant-specific, following the format: `https://{subdomain}.{domain}/api/v2/`
- Each user must provide their **subdomain**, **API key**, and optionally the account **domain** (`kanbanize.com` or `businessmap.io`). The domain defaults to `kanbanize.com` for existing connections.

Example request:

```
GET https://{subdomain}.{domain}/api/v2/users
Headers:
  apikey: {your_api_key}
```

For users with enabled Two-Factor Authentication (2FA), API V1 calls required an OTP header, but this applied to the now-deprecated V1 API.

The OpenAPI V2 specification in JSON format can be accessed at: `https://{subdomain}.kanbanize.com/openapi/json`.

## Features

### Workspace Management

Workspaces serve as organizational containers — the Account Owner creates the initial account infrastructure including Workspaces, Boards, custom roles, and invites users. You can list, create, and manage workspaces that group related boards.

### Board Management

Boards support an unlimited number of columns, sub-columns, and horizontal swimlanes, with features like WIP limits per column or board cell, default templates and assignees per board. Through the API you can create, read, update, archive, and delete boards, as well as retrieve and modify their structure (workflows, columns, lanes).

### Card and Task Management

You can create, update, and move cards, manage board configurations, and integrate real-time updates with other tools. Cards support properties such as title, description, assignee, priority, deadline, size, type, color, tags, stickers, custom fields, and external links. Cards can be moved between columns, lanes, and boards. You can also archive, discard, and restore cards.

### Subtask Management

You can break down complex work items into subtasks to monitor the progress of smaller activities, assign them to users, and convert them into separate kanban cards if necessary.

### Card Relationships and Links

You can visualize and track cross-team dependencies via different card links, establishing predecessor-successor and parent-child relationships between work items.

### Initiatives and Workflows

Boards consist of two workflows by default: the Initiatives Workflow (for projects/epics) and the Cards Workflow. The Initiatives Workflow is designed for senior team members and project managers, where larger projects are visualized through automated Initiatives.

### Custom Fields

Custom fields are created and managed at a global account level, accessible through the Administration menu. The API allows managing custom field definitions and their values on cards. Supported types include text, numeric, dropdown, and others.

### Comments and Attachments

You can add, update, and delete comments on cards. Files can be attached to kanban cards and previewed or downloaded directly from the card itself.

### User Management

Users are granted roles (default or custom), which control permissions for creating, moving, blocking, and updating cards, searching and filtering data, and configuring notifications.

### OKRs and Outcomes

The platform supports the OKR goal-setting framework through "measurable outcomes," using initiatives to visualize high-level goals/objectives and define their constituting key results.

### Business Rules (Automation)

Users can create flexible if-this-then-that policies that assign triggers to automatically catalyze other events in the system and send notifications. Business Rules can also invoke external web services with detailed filtering conditions.

## Events

Enable `board_events` using a Businessmap API key with permission to manage
webhooks. Active Kanban boards are discovered automatically (up to 1,000 per
discovery scan); archived boards and AI Canvases are excluded. There is no
manual URL setup. The [API lifecycle](https://demo.kanbanize.com/openapi/json)
uses `/boards`, `/webhooks`, and `/webhooks/{webhook_id}`.

The [provider delivery contract](https://knowledgebase.businessmap.io/hc/en-us/articles/360015393251-Businessmap-Webhooks)
sends a POST with a per-hook `x-kanbanize-secret` and the board ID. It does not
document a signed timestamp or delivery ID. The integration assigns a unique
ID per accepted request; repeated identical requests cannot be deduplicated.
For example, `card.created` returns
`{"boardId":1,"cardId":2,"userId":3,"company":"MyCompany"}`.

### Card Events

`card_changed` covers creation, details changes, blocking and unblocking,
linking and unlinking, discarding and restoring, deletion, movement, archiving,
and unarchiving. Output includes `boardId`, `cardId`, and `userId`.

### Subtask Events

`subtask_changed` covers subtask creation, update, and deletion. Output also
includes `subtaskId`.

### Comment Events

`comment_changed` covers comment creation, update, and deletion. Output also
includes `commentId`.

### Board Events

`board_changed` covers renaming, archiving, unarchiving, deletion, and structure
changes. Output includes `boardId` and `userId`.

Additionally, Kanbanize offers a more in-depth mechanism using Business Rules to invoke an external web-service, where you can build detailed filter/scenario conditions for when the webhook should be triggered — for example, when a card moves to a specific column and matches certain criteria.

## Current tool surface

The read-only `get_current_user`, `list_block_reasons`, and `list_card_types` tools
provide identity and property discovery. Existing tools retain their public keys
and field types. Card writes identify placement with column and lane IDs; board
and workflow inputs are checked against the board structure. Create and update
responses contain arrays of affected cards.

Card lists use plural ID filters and the `state` parameter. `includeArchived`
combines active and archived results, with up to 200 cards per state per page.
Logged time is sent to `/loggedTime` in seconds. Relationships use `PUT` and
`DELETE` on their parent, relative, predecessor, or successor resource URLs.
Scalar custom-field values use `PUT /cards/{card_id}/customFields/{field_id}`.

Source: [Official API v2 reference](https://demo.kanbanize.com/openapi),
[OpenAPI JSON](https://demo.kanbanize.com/openapi/json).
