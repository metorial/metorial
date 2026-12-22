Now let me get the available webhook events list:Now I have enough information to compile the specification. Let me also check for template-related webhook events, as some were mentioned (TemplateCreated, TemplateCreateFailed, SendFailed).

# Slates Specification for Boldsign

## Overview

BoldSign is an electronic signature platform by Syncfusion that provides APIs for sending, signing, tracking, and managing documents. It supports embedded signing experiences, reusable templates, identity verification, branding, and team/user management. The API base URL is `https://api.boldsign.com` for the US region, with region-specific URLs available (e.g., `https://api-eu.boldsign.com` for EU).

## Authentication

BoldSign supports two authentication methods:

### 1. API Key

- An easy alternative to OAuth for connecting to and authenticating BoldSign's API services.
- To make an HTTP request with API Key, the request header must include the `X-API-KEY`.
- Example: `X-API-KEY: {your API key}`
- You can generate up to 4 API keys at once. The generated API keys can be either in the Live or Sandbox environment but no more than 2 in a single environment.
- By default, all the scopes will be included when you generate an API key. Currently, this is not customizable.
- API keys can have an optional expiry date. If no expiry date is set, the API key will remain valid until it is manually deleted.

### 2. OAuth 2.0

- OAuth2 is a protocol allowing applications to authenticate with the BoldSign API, and the security implementation is based on the OpenID Connect framework. To obtain an access token and make calls to the API, you can use any of BoldSign's supported OAuth2 authentication workflows, such as Client Credential or Authorization Code Grant.
- An Implicit flow is also supported for client-side applications.
- **Authorization URL:** `https://account.boldsign.com/connect/authorize`
- **Token URL:** `https://account.boldsign.com/connect/token`
- **Credentials required:** Client ID and Client Secret, obtained by creating an OAuth App in the BoldSign dashboard.
- The access token is passed in the `Authorization: Bearer {token}` header.
- Access tokens expire after 3600 seconds (1 hour). Refresh tokens are supported via the `offline_access` scope, with an optional sliding expiration mode.
- **PKCE** (Proof Key for Code Exchange with S256 challenge method) is supported and used in the Authorization Code flow.

**Known OAuth Scopes:**

- `openid`, `profile`, `email` — standard OIDC scopes
- `offline_access` — for obtaining refresh tokens
- `BoldSign.Documents.All` — access to document operations
- `BoldSign.Templates.All` — access to template operations

**Billing Option:** When creating an OAuth app, you choose whether API usage charges are billed to your account or to the connecting user's account.

## Features

### Document Sending & Signing

Send documents (PDF, Word, etc.) for electronic signature to one or more recipients. It is not mandatory for the signers to have a BoldSign account. The signer can sign a document sent by another user with or without a BoldSign account. Supports self-signing, signing order enforcement, expiry dates, automatic reminders, and CC recipients. Documents can also be sent on behalf of another user (useful for multi-tenant/SaaS use cases).

### Document Management

List, search, and filter documents by status. Retrieve document details and history, download signed documents and audit trails, revoke in-progress documents, extend expiry, send reminders, delete documents, and manage document tags.

### Templates

Create reusable document templates with predefined roles, form fields, and settings. When you need to send the same contracts out for signature to different groups of people repeatedly, you can use templates to save time. Once a template is created, sending contracts using that template takes less than a minute. Templates can be shared with teams, and documents can be created from single or multiple merged templates. Templates support tag management and editing.

### Form Fields & Text Tags

Place signature fields, text boxes, checkboxes, radio buttons, dropdowns, date fields, images, attachments, hyperlinks, labels, and more on documents using coordinate-based positioning. Using the text tag feature, developers can put invisible text in the place of fields, and the BoldSign API will automatically convert those to actual fields before sending. Form fields support prefilling, conditional rules, validation, data syncing, collaborative editing, and custom fonts.

### Embedded Experiences

Embed the document sending, signing, and template creation/editing processes directly within your application using iFrames or popup windows. This includes embedded signing links, embedded request creation (from scratch or from templates), and embedded template management. The embedded UI supports custom branding and locale settings.

### Signer Authentication

Require signers to verify their identity before accessing documents. Supported authentication methods include access codes, Email OTP, and SMS OTP. Authentication can be added or removed after a document has been sent.

### Identity Verification

Verify signer identities using ID document verification. Retrieve verification reports and images, and optionally prefill form fields using verified data. Supports an embedded manual verification flow and a sandbox mode for testing.

### Branding

Customize the appearance for your signers by incorporating your brand's logo, colors, and legal terms. You can also add and manage multiple brands within a single account and select the appropriate brand before sending each document.

### Sender Identities

Create and manage sender identities to send documents on behalf of other users. Identities require approval from the target user. You can list, update, delete, and resend invitations for identities.

### Users & Teams

Create and manage users within your organization, assign roles, update metadata, transfer users between teams, and resend or cancel invitations. Create and manage teams with configurable settings.

### Contacts & Contact Groups

Manage a contact book of signers and organize them into groups for easier document distribution.

### Custom Fields

Create organization-level custom form fields that can be reused across documents and templates. Supports embedded creation via URL.

### Audit Trail

Track every action taken on a document with a detailed, tamper-proof audit log for full transparency. Audit trails can be downloaded separately or combined with the signed document.

## Document events

Enable `document_completed`, `document_declined`, `document_revoked`, or
`document_expired` with a US or EU connection that can list documents. This
uses the authenticated [My Documents list](https://developers.boldsign.com/documents/list-documents/).
BoldSign's [webhook setup](https://developers.boldsign.com/webhooks/setting-webhook)
requires URL verification before it exposes the endpoint's signing secret, so
no webhook setup is required for these events.

The first poll establishes a baseline. Subsequent 15-minute polls look back
up to 24 hours for activity since activation, scanning at most 20 pages of 100
documents without advancing an incomplete scan. A saved checkpoint is required.
`activityAt` is the latest document activity timestamp, not necessarily the
time of the status transition. These events observe current status, so they
cannot recover intermediate changes, deleted documents, or activity outside
the lookback. The event ID combines region, document ID, and status; repeated
observations are suppressed within the window. Later activity can surface the
same terminal status again after its prior observation ages out.

```json
{
  "region": "us",
  "documentId": "755195d8-xxxx-xxxx-xxxx-88ff77d35419",
  "title": "Agreement",
  "status": "Completed",
  "activityAt": "2026-12-21T18:00:00.000Z"
}
```

See the [BoldSign status reference](https://developers.boldsign.com/how-to-guides/track-the-esignature-document-based-on-status).
