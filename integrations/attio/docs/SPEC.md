# Attio Integration Specification

## Overview

Attio is a customizable, data-driven CRM platform. The public API allows you to manipulate records, lists, notes, tasks and more. It allows developers to build apps that read and write information to and from Attio workspaces, and subscribe to events in realtime using webhooks.

## Authentication

Attio supports two authentication methods:

### 1. Access Tokens (API Keys)

There are two ways to authenticate with Attio: access tokens, or OAuth. Access tokens are scoped to a single workspace, while OAuth is only required if you plan on publishing an integration.

In order to generate an API key for your workspace, you must be an admin. From the dropdown beside your workspace name, click Workspace settings. Click the Developers tab. Click + New access token. Give your new access token a name. Set the appropriate Scopes for the token.

Tokens do not expire, but can be deleted at any time.

Your access token must be included in the Authorization header using the Bearer scheme. HTTP Basic Authentication is also supported (token as username, blank password) but Bearer is recommended.

By default, new access tokens don't have any scopes configured. You'll need to specify the scopes you need, which varies depending on the endpoints you're hitting - for example, reading a record requires both the "object configuration" and "record" scopes.

### 2. OAuth 2.0

Attio supports OAuth 2.0 using the Authorization Code Grant Flow (RFC 6749 section 4.1).

- **Authorization URL:** `https://app.attio.com/authorize`
- **Token URL:** `https://app.attio.com/oauth/token`
- Required parameters: `client_id`, `client_secret`, `redirect_uri`, `response_type=code`
- The token exchange uses `grant_type=authorization_code` with `Content-Type: application/x-www-form-urlencoded`.

For security reasons, new OAuth apps require publication approval before being usable across workspaces. While developing, your integration will be able to grant tokens for the workspace it is hosted in.

### Scopes

Scopes control access granularity. Known scopes include (based on API endpoint requirements): `object_configuration:read`, `record_permission:read`, `record:read`, `record:read-write`, `task:read`, `task:read-write`, `user_management:read`, `note:read`, `note:read-write`, `webhook:read`, `webhook:read-write`, `list:read`, `list:read-write`, `comment:read`, `comment:read-write`. Scopes are configured per token or per OAuth app.

## Features

### Record Management

Manage CRM records across customizable objects (e.g., People, Companies, Deals, and custom objects). Create, read, update, delete, and search/filter records. Records support an "assert" operation (upsert) that matches on a unique attribute (e.g., email address) to create or update without duplicates.

### Object & Attribute Configuration

Define and manage the data model of your workspace. Create custom objects and configure attributes (fields) on objects or lists. Supports various attribute types including text, email, domain, select, multi-select, currency, status, phone, checkbox, number, and rating. Attributes can be archived.

### Lists & Entries

Lists allow organizing records into structured collections (e.g., sales pipelines, recruitment pipelines). Add records to lists as entries, manage entry attributes, and query entries with filters. Entries can be asserted (upserted) by parent record.

### Notes

Create and manage notes attached to records. Notes reference a parent object and record. Supports reading, creating, and deleting notes.

### Tasks

Create and manage tasks within the workspace. Tasks can be assigned to workspace members and linked to records. Supports creating, listing, updating, and completing tasks.

### Comments & Threads

Manage threaded comments on records, notes, or other entities. Create, read, and delete comments within threads.

### Workspace Members

Read information about members of the workspace, including their roles and details.

### Meetings & Call Recordings

Access meeting data and call recording information including transcripts.

## Events

Enable callbacks on a workspace-level connection with `webhook:read-write`. Registration and removal are automatic for that workspace and Attio app. The subscriptions cover standard and custom objects:

| Trigger | Attio event |
| --- | --- |
| `record_created` | [`record.created`](https://docs.attio.com/rest-api/webhook-reference/record-events/recordcreated) |
| `record_updated` | [`record.updated`](https://docs.attio.com/rest-api/webhook-reference/record-events/recordupdated) |
| `record_deleted` | [`record.deleted`](https://docs.attio.com/rest-api/webhook-reference/record-events/recorddeleted) |

Example `record.updated` output:

```json
{
  "workspaceId": "14beef7a-99f7-4534-a87e-70b564330a4c",
  "objectId": "97052eb9-e65e-443f-a297-f2d9a4a7f795",
  "recordId": "bf071e1f-6035-429d-b874-d83ea64ea13b",
  "attributeId": "41252299-f8c7-4b5e-99c9-4ff8321d2f96",
  "actor": { "type": "workspace-member", "id": "50cf242c-7fa3-4cad-87d0-75b1af71c57b" }
}
```

`attributeId` is specific to updates. The webhook does not include record field values. Event IDs combine Attio's retry-stable `Idempotency-Key` and the event's position in the delivery. Attio signs the body but does not supply a signed timestamp, so deliveries cannot be aged independently of duplicate detection. See the [webhook guide](https://docs.attio.com/rest-api/guides/webhooks).
