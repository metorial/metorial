# Agility CMS API Reference

## Overview

Agility CMS is a cloud-based headless content management system that provides APIs for managing and delivering structured content, pages, and media assets. It offers a set of APIs — Content Fetch, Content Management, and Content Sync, as well as GraphQL as an alternative way to access content. It is built on Microsoft Azure infrastructure and supports multi-locale content delivery.

## Authentication

Agility CMS uses two different authentication methods depending on the API being accessed:

### Content Fetch API & GraphQL — API Key Authentication

The API Key is a secret used for authentication that must be included in the header for each REST API request. To authenticate:

1. Obtain your **GUID** (instance ID) and **API Key** by navigating to Settings > API Keys in the Agility CMS dashboard.
2. There are two API key types: **fetch** (published content) and **preview** (returns unpublished content).
3. You can create as many API Keys as you see fit. API Keys may also have an optional expiry date.
4. Include the API key in the `APIKey` header of each request. Example:
   ```
   curl https://api.aglty.io/{guid}/preview/en-us/list/posts --header "APIKey: your-api-key"
   ```
5. The base API URL varies by hosting region (e.g., `api.aglty.io` for USA).

### Content Management API — OAuth 2.0

OAuth 2.0 authentication ensures secure access to your Agility CMS instances and content models. The flow is:

1. Redirect the user to `https://mgmt.aglty.io/oauth/authorize` with parameters: `response_type=code`, `redirect_uri`, `state`, and `scope` (e.g., `openid profile email offline_access`).
2. Exchange the authorization code for an access token by POSTing to `https://mgmt.aglty.io/oauth/token` with the `code` parameter.
3. The response includes `access_token`, `refresh_token`, and `expires_in`.
4. When the access token expires, refresh it by POSTing to `https://mgmt.aglty.io/oauth/refresh` with the `refresh_token`.
5. All Management API requests require the instance **GUID** and a **locale** code (e.g., `en-us`) in addition to the access token.

## Features

### Content Retrieval

The Content Fetch API is a REST API endpoint for all the Content and Pages in your Agility Instance. It allows fetching individual content items by ID, content lists by reference name (with sorting and filtering), page data, and sitemaps (flat or nested). A locale code is required for all content requests. Content can be retrieved in either published (live) or preview (staging) mode depending on the API key type used.

### GraphQL Content Access

Agility instances come with a GraphQL schema based on its defined content models. GraphQL provides flexible field selection, multiple queries in a single request, and filtering/sorting capabilities. GraphQL currently supports fetching content from the Content area; support for Pages, Page Templates, and Page Modules is under development.

### Content Management

The Content Management API allows programmatically managing content in Agility CMS, offering a robust toolkit for content imports, updates, and integrations. This includes:

- Creating, updating, deleting, publishing, and unpublishing content items and pages
- Workflow operations: approving, declining, requesting approval for content items
- Bulk content creation and batch workflow operations (publish, unpublish, approve, decline entire batches)
- Content history and comments retrieval

### Page Management

Pages can be created, updated, deleted, and organized in a tree structure. Operations include retrieving page trees, managing page templates, configuring content zones on pages, managing page security settings, and moving pages within the hierarchy.

### Media & Asset Management

Media management allows retrieving, uploading, and deleting media assets. Additional capabilities include managing galleries, creating/deleting/renaming folders, and moving files between locations.

### Content Models

Content models (schemas) can be retrieved, created, updated, and deleted. Both content modules and page modules can be managed, allowing programmatic configuration of the content structure.

### Content Sync

The Content Sync API minimizes REST API calls by enabling local caching of content for server-side rendered web apps and static site generators. It employs sync tokens to fetch only updated content, optimizing synchronization.

### URL Redirections

URL redirections can be managed programmatically through the Management API.

### User Management

Instance users can be listed, created/updated, and deleted through the Management API.

### Webhook Management

Webhooks are created, retrieved, listed, and deleted via the regional
[Management API](https://agilitycms.com/docs/api-reference/management) under
`/api/v1/instance/{guid}/webhook`. The webhook belongs to an instance, not a
locale. Use the existing regional OAuth method with webhook management
permission. Full Control allows recovery of the signing secret if the create
response is lost. Fetch and preview keys cannot manage webhooks. See the
[webhook lifecycle](https://agilitycms.com/docs/javascript/management-sdk/webhooks).
When verifying an existing hook or confirming removal after a `404`, the
integration reads up to ten pages of 20 hooks. If the list does not finish,
it surfaces an error instead of creating a possible duplicate or confirming
an unverified removal.

## Events

Enable callbacks on the OAuth connection. The `content_events` group
automatically subscribes the configured instance to Content Save, Content
Publish, and Content Workflow events.

| Agility state | Trigger | Event type |
| --- | --- | --- |
| `Saved` | `content_saved` | `content.saved` |
| `Published` | `content_published` | `content.published` |
| `Deleted` | `content_removed` | `content.removed` |
| `AwaitingApproval` | `approval_requested` | `content.awaiting_approval` |
| `Approved` | `content_approved` | `content.approved` |
| `Declined` | `content_declined` | `content.declined` |

`Deleted` covers deletion, unpublishing, and scheduled unpublishing. Deliveries
without a content or page ID (for example, some redirect or list changes) are
not item or page triggers. The output describes the change, not the content:

```json
{
  "instanceGuid": "046a1a87",
  "state": "Published",
  "resourceType": "content",
  "resourceId": 39,
  "versionId": 300,
  "languageCode": "en-us",
  "referenceName": "posts",
  "changedAt": "2019-11-06T15:10:24.9905899Z"
}
```

The event ID is Agility's opaque `webhook-id`, reused across retries.
[Secure delivery](https://agilitycms.com/docs/developers/verifying-signed-webhooks)
signs the raw request with a per-hook secret and a five-minute timestamp
tolerance; the body must identify the configured instance. The subscription
enables three fast retries (~30 seconds first, then four times each delay with
jitter). Agility does not follow redirects, and attempts time out after 30
seconds. There is no ordering guarantee or historical backfill. See
[events and delivery limits](https://agilitycms.com/docs/developers/webhook-events-and-payloads).
