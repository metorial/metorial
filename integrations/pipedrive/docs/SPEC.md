# Pipedrive Integration Specification

## Overview

Pipedrive is a cloud-based CRM platform designed for sales teams to manage their sales pipelines, deals, contacts, activities, and products. Pipedrive offers a RESTful API suitable for building apps and integrations around Pipedrive, covering deals, leads, persons, organizations, activities, products, and more.

## Authentication

Pipedrive supports two authentication methods:

### 1. API Token

Use the API token for your own internal tools that are running on a secure server. The API token must be provided in the `x-api-token` header.

- The token can be found in the Pipedrive web app under **Settings > Personal preferences > API**.
- You can only have one valid API token at a time. Generating a new one will invalidate the previous token.
- You'll need a separate API token for each company you're added to.
- API requests are made to `https://{COMPANYDOMAIN}.pipedrive.com/api/v1/`.

### 2. OAuth 2.0 (Authorization Code Flow)

The recommended authorization protocol for all public apps available in the Pipedrive Marketplace is the industry-standard OAuth 2.0 protocol.

- **Authorization endpoint:** `https://oauth.pipedrive.com/oauth/authorize`
- **Token endpoint:** `https://oauth.pipedrive.com/oauth/token`
- **Revocation endpoint:** `https://oauth.pipedrive.com/oauth/revoke`
- **Credentials required:** `client_id` and `client_secret`, obtained by registering an app in the Pipedrive Developer Hub.
- Token exchange is authenticated via Base64-encoded string containing the client_id and client_secret values. The header value should be `Basic <base64(client_id:client_secret)>`.
- Access tokens are short-lived (typically 1 hour). After the period expires, the access_token will be invalid. To refresh the access_token, you must use the refresh_token.
- API requests use the `Authorization: Bearer {access_token}` header and are made to `https://{COMPANYDOMAIN}.pipedrive.com/api/v1/`.

### OAuth 2.0 Scopes

Scopes follow a `{resource}:{permission}` pattern. The available scopes are:

| Scope                    | Description                                                                    |
| ------------------------ | ------------------------------------------------------------------------------ |
| `base`                   | Basic info (always enabled): authorized user settings, currencies              |
| `deals:read`             | Read deals, pipelines, stages, notes, files, filters, statistics               |
| `deals:full`             | Full CRUD on deals, participants, followers, notes, files, filters             |
| `mail:read`              | Read mail threads and messages                                                 |
| `mail:full`              | Read, update, delete mail threads and messages                                 |
| `activities:read`        | Read activities, activity fields and types                                     |
| `activities:full`        | Full CRUD on activities, files, filters                                        |
| `contacts:read`          | Read persons, organizations, related fields, followers                         |
| `contacts:full`          | Full CRUD on persons, organizations, followers, notes, files                   |
| `products:read`          | Read products, product fields, followers                                       |
| `products:full`          | Full CRUD on products and product fields                                       |
| `deal-fields:full`       | Full CRUD on deal custom fields                                                |
| `product-fields:full`    | Full CRUD on product custom fields                                             |
| `contact-fields:full`    | Full CRUD on person and organization custom fields                             |
| `users:read`             | Read users, permissions, roles, teams                                          |
| `recents:read`           | Read recent changes across the account                                         |
| `search:read`            | Search across deals, persons, organizations, files, products                   |
| `admin`                  | Manage pipelines, stages, fields, activity types, users, permissions, webhooks |
| `leads:read`             | Read leads and lead labels                                                     |
| `leads:full`             | Full CRUD on leads and lead labels                                             |
| `goals:read`             | Read goals                                                                     |
| `goals:full`             | Full CRUD on goals                                                             |
| `projects:read`          | Read projects, boards, phases, tasks, templates                                |
| `projects:full`          | Full CRUD on projects and tasks                                                |
| `webhooks:read`          | Read webhooks created by the app                                               |
| `webhooks:full`          | Create, read, and delete webhooks                                              |
| `phone-integration`      | Log calls and play recordings                                                  |
| `video-calls`            | Register as video call provider and create conference links                    |
| `messengers-integration` | Register as messaging integration provider                                     |

## Features

### Deals Management

Create, read, update, delete, and merge deals in sales pipelines. Deals can have participants, followers, products, notes, files, and activities attached. Deals move through configurable pipeline stages. Supports archiving, duplicating, and converting deals to/from leads.

### Leads Management

Leads are prequalified, potential deals that are kept in a separate inbox called the Leads Inbox. Leads can subsequently be converted to deals via the Pipedrive web app and added to a pipeline. Leads support labels, sources, notes, and activities. Leads can be searched and archived.

### Contacts (Persons & Organizations)

Manage persons and organizations as contact records. Persons and organizations can be linked, merged, searched, and have followers, notes, files, and custom fields. Organization relationships can be defined to model parent-child or related company structures.

### Activities

Schedule and track activities (calls, meetings, tasks, etc.) linked to deals, persons, or organizations. Custom activity types can be configured. Activities can be filtered by user, type, or related entity.

### Products

Manage a product catalog with pricing, custom fields, variations, and images. Products can be attached to deals with quantities and pricing. Product fields are independently customizable.

### Pipelines & Stages

Configure sales pipelines with ordered stages. Deals flow through stages within a pipeline. Provides conversion and movement statistics per pipeline.

### Notes & Files

Attach notes (with comments) and files to deals, persons, organizations, and leads. Supports both direct file uploads and remote file links.

### Mail Tracking

Mail is tracked and associated with persons and deals through Pipedrive's email sync and Smart Bcc features. Read mail threads and messages linked to contacts and deals.

### Projects & Tasks

Manage projects with boards, phases, and tasks. Projects can be linked to deals and contacts. Project templates provide reusable workflows.

### Goals

Define and track sales goals. Goals can be assigned to a company, team, or individual user, with configurable intervals and result tracking.

### Users & Permissions

Read user data, permission sets, roles, and team assignments. Admin-level access allows managing users, roles, and permission structures.

### Custom Fields

Entity fields endpoints allow you to obtain the near-complete schema of the respective core entities. You can add, update, and delete main and custom fields through these adjacent entities. Custom fields are supported on deals, persons, organizations, and products.

### Search

Search globally across deals, leads, persons, organizations, files, and products. Supports field-level search for precise queries.

### Subscriptions & Installments

Manage recurring and installment-based subscriptions attached to deals, including payment tracking.

### Call Logging

Log call metadata (duration, outcome, etc.) and attach call recordings to Pipedrive via the phone integration scope.

### Filters

Create and manage reusable filters for deals, persons, organizations, activities, and products to segment data views.

## Events

Enable callbacks on a Pipedrive connection that can manage webhooks. OAuth uses `webhooks:full` or `admin`; an API token uses its user's permissions. A v2 webhook subscribes to `*.deal` automatically. OAuth app-specific webhooks are scoped to the connected app and user. If an older OAuth connection has not yet refreshed since the update, reconnect it to enable events immediately. Pipedrive authorizes delivery as the connected user, so events from deals that user cannot see are not included.

| Trigger | Pipedrive event |
| --- | --- |
| `deal_created` | `create.deal` |
| `deal_updated` | `change.deal` |
| `deal_deleted` | `delete.deal` |

Example update output (some snapshot fields omitted here):

```json
{
  "companyId": "8087566",
  "dealId": "8",
  "actorId": "12415231",
  "occurredAt": "2022-11-24T15:11:55.724Z",
  "title": "Sample Org deal",
  "status": "open",
  "pipelineId": 1,
  "stageId": 2,
  "deal": { "id": 8, "title": "Sample Org deal", "value": 100 },
  "previous": { "value": 50 }
}
```

`previous` is null for creation and contains changed fields for updates; `deal` is null for deletion and `previous` contains the last snapshot. Event IDs are Pipedrive's `meta.id` and stay the same on retry. Deliveries use per-webhook HTTP Basic credentials over HTTPS. Pipedrive does not sign the body; deliveries with event times more than 24 hours old or five minutes in the future are not accepted. See the [event format and delivery policy](https://pipedrive.readme.io/docs/guide-for-webhooks-v2).

### Delivery recovery

[Pipedrive deletes a webhook](https://pipedrive.readme.io/docs/guide-for-webhooks-v2#webhooks-policy) after three consecutive days without a successful delivery. Where automatic renewal is available, newly registered deal webhooks are checked every six hours. The check leaves temporarily inactive webhooks alone. It replaces a confirmed missing or removed webhook, and can adopt a replacement already visible with the expected callback URL, event settings, and credentials. If Pipedrive cannot confirm a create attempt, the next check looks for the replacement and creates one only if the webhook is still missing.

If a known deal change produces no event, check the last delivery status under **Settings > Tools and apps > Webhooks** for a general webhook. For an [app-specific webhook](https://pipedrive.readme.io/docs/webhooks-for-apps), check [the webhook list](https://developers.pipedrive.com/docs/api/v1/Webhooks#getWebhooks) using the same Pipedrive OAuth app and user; it won't appear in the Pipedrive UI. Compare the callback URL and `*.deal` subscription. After fixing the delivery problem, if the hook is still missing or a conflicting registration blocks recovery, disable the callback. If a conflicting provider hook blocks cleanup, verify it belongs to that callback and remove it. Once cleanup is confirmed, enable the callback again to register a fresh webhook. Use the same steps for older registrations without scheduled checks. Do not create a replacement in Pipedrive manually. Events missed while the webhook was unavailable are not backfilled.
