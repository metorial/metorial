# Zoho Integration Specification

## Overview

Zoho is an Indian multinational technology company offering a suite of over 55 cloud-based software products covering CRM, accounting, HR, project management, helpdesk, email, marketing, analytics, and more. Zoho has over 45 integrated applications, mainly designed for small and medium-sized businesses (SMBs), but scalable for larger enterprises, spanning categories including customer relationship management, marketing, sales, customer support, finance, human resources, collaboration, productivity, operations, IT management, and analytics. All Zoho products share a unified authentication system through Zoho Accounts.

## Authentication

Zoho uses **OAuth 2.0** as its authentication protocol across all products. OAuth 2.0 allows you to grant a third-party application delegated access to the protected resources of Zoho via Zoho APIs.

### Registration

To access the resources of Zoho using the various Zoho APIs, you will need to register your application with Zoho first. On successful registration, you will get a Client ID and Client secret, which you can use to get the access token needed to make API calls.

Register a server-based regular regional or Multi-DC application at the **Zoho API Console**: `https://api-console.zoho.com/`. Supply that application's Client ID and Client Secret when connecting; the integration uses them unchanged.

Client types supported:

- **Server-based Applications**: Web apps running on a dedicated HTTP server (standard for integrations).
- **Client-based Applications**: Browser-only apps independent of a web server.
- **Mobile Applications**: Apps installed on smartphones and tablets.
- **Non-browser Mobile Applications**: Devices without browser provisioning (smart TVs, printers).
- **Self Client**: Stand-alone applications that perform only back-end jobs (without any manual intervention) like data sync.

### OAuth 2.0 Flow (Authorization Code Grant)

Zoho uses the **authorization code grant type**. The flow is:

1. **Application Selection**: Require `applicationType` as either `regional` or `multi_dc`; there is no default. A regional application also requires the region where it is registered. A Multi-DC application may omit `region`, or provide one as an expected-region constraint.

2. **Authorization Request**: Start a regional application at its selected regional Accounts origin. Start a Multi-DC application at the global Accounts origin:

   ```
   https://accounts.zoho.com/oauth/v2/auth?client_id={client_id}&response_type=code&redirect_uri={redirect_uri}&scope={scope}&access_type=offline
   ```

3. **Validate Callback Routing**: Treat `location` and `accounts-server` as optional routing hints. Validate every supplied value against the exact supported regions and Accounts origins, and require them to agree when both are present. Without either hint, use the selected region for a regional application; for a regionless Multi-DC application, try token exchange only at the integration's fixed supported Accounts origins until Zoho accepts the code. Multi-DC discovery requires shared OAuth credentials across the enabled data centers.

4. **Exchange Code for Tokens**: POST to the resolved regional Accounts origin, for example:

   ```
   https://accounts.zoho.eu/oauth/v2/token
   ```

   With parameters: `client_id`, `client_secret`, `grant_type=authorization_code`, `code`, `redirect_uri`.

   Validate the returned `api_domain` against the resolved callback region before saving it. Persist the application type, inferred/resolved region, Accounts origin, API domain, and token state. Generic APIs such as CRM and Books use this validated origin rather than reconstructing one from the region.

5. **Use Access Token**: Most APIs in this combined package pass the access token with Zoho's `Zoho-oauthtoken` scheme. Zoho Projects V3 instead documents the standard `Bearer` scheme.

   ```
   Authorization: Zoho-oauthtoken {access_token}
   Authorization: Bearer {access_token} // Projects V3
   ```

6. **Refresh Token**: Access tokens are valid for only 1 hour. Refresh through the persisted regional Accounts origin and preserve the existing refresh token when Zoho omits a replacement. Set `access_type=offline` in the authorization request to receive the initial refresh token.

### Scopes

Scope limits the level of access the application can have. For example, if the client only needs to access the Invoices module in Zoho Books, that can be defined in the scope. The resource server will provide access only to that module. It can also be defined what kind of operations (create/read/update/delete) are permissible.

Scope format: `ServiceName.ScopeName.OperationType`

- **ServiceName**: The Zoho product (e.g., `ZohoCRM`, `ZohoBooks`, `ZohoDesk`, `ZohoPeople`, `ZohoProjects`, `ZohoMail`, etc.)
- **ScopeName**: The module within the service (e.g., `modules`, `contacts`, `users`, `settings`)
- **OperationType**: Can be ALL, READ, UPDATE, DELETE (ALL gives access to perform all operations).

Examples: `ZohoCRM.modules.leads.READ`, `ZohoBooks.purchaseorders.UPDATE`, `ZohoCRM.settings.ALL`

Multiple scopes should be separated by commas.

#### Declared Scope Contract

The OAuth scope list is defined in `src/auth.ts`. It covers the 172 tools across CRM, Bigin, Books, Inventory, Invoice, Desk, Mail, People, and Projects, plus current-user discovery. Finance products request their full-access scopes; resource-specific duplicate finance scopes are omitted. Deal events use existing CRM query and organization scopes, without CRM notification or Desk webhook scopes.

Existing connections must be reauthorized to grant newly added product scopes. Access still depends on product subscriptions, permissions, and regional availability.

### Data Centers

Data protection and privacy laws in multiple countries state that user data can only be stored in data centers located on that country's soil. In compliance, Zoho has set up data centers in multiple countries. Each data center only holds the data of users who have registered at that domain.

The integration advertises one `oauth` method for the exact subset below. Accounts origins are callback and refresh allowlist entries. API origins are the only accepted `api_domain` values for generic product calls:

| Region       | Accounts URL             | API Domain            |
| ------------ | ------------------------ | --------------------- |
| US           | `accounts.zoho.com`      | `www.zohoapis.com`    |
| EU           | `accounts.zoho.eu`       | `www.zohoapis.eu`     |
| India        | `accounts.zoho.in`       | `www.zohoapis.in`     |
| Australia    | `accounts.zoho.com.au`   | `www.zohoapis.com.au` |
| Japan        | `accounts.zoho.jp`       | `www.zohoapis.jp`     |
| Canada       | `accounts.zohocloud.ca`  | `www.zohoapis.ca`     |
| Saudi Arabia | `accounts.zoho.sa`       | `www.zohoapis.sa`     |
| UK           | `accounts.zoho.uk`       | `www.zohoapis.uk`     |

Regular regional authorization starts at the selected regional Accounts origin. Multi-DC authorization starts at `https://accounts.zoho.com`; its callback infers the actual region unless the user supplied an expected-region constraint. Code exchange and refresh use the exact validated callback Accounts origin. Desk and People use explicit regional service-origin maps because they do not share the generic API origin.

## Features

### CRM (Zoho CRM)

Manage the full sales lifecycle including leads, contacts, accounts, deals, tasks, events, and calls. Access and work with almost all of Zoho CRM's components using REST API. Fetch, create, update or delete any sort of information stored in your account. Use simple HTTP methods to fetch components like records, modules, and custom views.

- Supports custom modules and fields.
- CRM Object Query Language (COQL) allows constructing queries to fetch data, similar to MySQL SELECT queries.
- Bulk API for retrieving or uploading large amounts of data asynchronously, useful for migration, data backup, and initial sync.

### Helpdesk (Zoho Desk)

Manage support tickets, contacts, accounts, tasks, calls, and events.

- Supports department-based filtering.
- Includes instant messaging session and message management.

### Accounting & Finance (Zoho Books)

The Zoho Books API allows you to perform many accounting operations that you do with the web client. This package implements organization discovery, invoices, contacts, expenses, items, bills, payments, journals, estimates, orders, projects, and time entries.

- There are 8 different domains for Zoho Books' APIs, and you must use the one applicable to your organization.
- Requires an Organization ID for API calls.

### HR Management (Zoho People)

Manage employee records, forms, leave, attendance, timesheets, and HR processes. Zoho People APIs use selected scopes, which control the type of resource that the client application can access.

- Supports custom forms and fields.

### Project Management (Zoho Projects)

Zoho Projects provides REST APIs to manage projects, connect third party applications, and transfer or retrieve data. This generic Zoho package currently implements portal discovery, project management, task management, and milestone listing.

- Supports custom modules with configurable layouts.
- Requires a Portal ID in API calls.
- Projects calls use V3 through an explicit regional Projects host selected from the validated auth region. Published Projects V3 hosts cover US, EU, IN, AU, JP, and CA; Projects calls fail closed in SA and UK while the other Zoho APIs remain available there. Project and task status mutations require V3 status IDs. Owner inputs require ZPUIDs rather than V2 user IDs or ZUIDs. The legacy project `template` list filter and milestone `completed`/`notcompleted` filters are unsupported because no documented V3 mapping exists. See [Projects V3 Migration](./PROJECTS_V3_MIGRATION.md) for endpoint mappings, compatibility adapters, and the live release gate.

### Bigin, Inventory, Invoice, and Mail

Bigin tools manage CRM records, metadata, notes, tags, and related records. Inventory tools manage stock, locations, transfers, packages, shipments, purchasing, and sales. Invoice tools manage billing documents, contacts, items, payments, expenses, projects, time entries, and recurring invoices. Mail tools manage messages, folders, labels, tasks, notes, bookmarks, and account discovery.

Use each product's organization or account discovery tool before passing an explicit resource ID to subsequent operations.

## Events

Enable `crm_deal_created` and `crm_deal_updated` callbacks on a Zoho connection with access to CRM Deals, COQL, and CRM organization details. No webhook setup is needed. The first check establishes the starting point; it does not report historical deals. The integration checks [CRM Deals through COQL](https://www.zoho.com/crm/developer/docs/api/v8/COQL-Overview.html) about every 15 minutes using `Created_Time` for new deals and `Modified_Time` for edits.

Example `crm.deal.updated` output:

```json
{
  "organizationId": "5725767000000020005",
  "dealId": "5725767000002889886",
  "name": "Office renewal",
  "stage": "Qualification",
  "createdAt": "2026-12-21T14:00:00.000Z",
  "modifiedAt": "2026-12-21T14:15:00.000Z"
}
```

Event IDs combine event type, organization ID, deal ID, and the corresponding timestamp. The check waits two minutes before reading new timestamps; large batches may take additional checks to finish. COQL timestamps have second-level precision. If an edit happens in the same second as creation, `Created_Time` and `Modified_Time` can be identical and only a creation event is reported. Multiple edits to the same deal in one second also share an update ID and are indistinguishable. These events report visible snapshots, not an edit history: changes between checks may be combined, and records deleted before a check or first visible after their time window closes may not be observed. Deletions and CRM modules other than Deals are not included.
