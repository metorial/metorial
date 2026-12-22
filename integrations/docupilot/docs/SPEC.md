# Docupilot Specification

## Overview

Docupilot is a document automation/generation software that allows you to create efficient document workflows for your business. It replaces manual filling in of repetitive documents with a template-based system which reduces the amount of time spent on generating content manually and also human errors. It generates PDFs, DOCX files, contracts, invoices and more with data from online services.

## Authentication

Docupilot supports API Key + Secret authentication for its V2 API.

**V2 API Authentication (Current):**

1. APIs can be accessed using a combination of API Key and Secret created from the **API Settings** section. Go to **Settings > API Settings** to create a new API key. Copy the Key & Secret - download the copy if needed. The secret cannot be retrieved again.

2. The base64 encoded value of `key:secret` will be your API credential. Encode it as follows:

   ```
   echo -n YOUR_API_KEY:YOUR_API_SECRET | base64
   ```

3. Use the resulting base64 string as a Bearer token in the `Authorization` header:

   ```
   Authorization: Bearer <Base64 encoded key:secret>
   ```

4. The `X-Workspace` header is required to be sent for all APIs that interact with your Workspace (e.g., Templates, etc.). This header holds the ID of your workspace for which the request is being made. You can locate your Workspace ID on the Workspace details page.

**Required credentials:**

- **API Key**: Generated from Settings > API Settings
- **API Secret**: Provided once at key creation time
- **Workspace ID**: Found on the Workspace details page in dashboard Settings

**Base URL:** `https://api.docupilot.app` for existing workspace operations. Current-user requests use `https://api-us1.docupilot.app/accounts/user/me/`, as documented by the current public API overview.

Detailed V2 workspace request/response schemas are available from your organization at `https://<YOUR_SUBDOMAIN>.docupilot.app/~/dashboard/api-docs/swagger-ui/`. This refresh preserves existing workspace routes and payloads because that reference requires a tenant session.

## Features

### Template Management

Allows listing, retrieving, creating, updating, and deleting document templates. Templates can be filtered and organized by folder. Templates support multiple document types, and Docupilot offers an online builder tool for creating custom templates from scratch. Supported template formats include DOCX, PPTX, XLSX, Fillable PDF, and an online HTML document builder. Output types include PDF, HTML, PNG (for builder templates), DOCX, and PDF (for DOCX templates).

- Templates use merge fields (tokens) in `{{field_name}}` syntax for dynamic content.
- Templates can be set to Publish or Draft status.
- Auto-numbering can be enabled to display a unique number across each generated document.
- For PDF output, password protection can be configured, including dynamic passwords using tokens.

### Document Generation (Merge)

Allows creating a new document from a template by merging data into it. The body parameters depend on the tokens configured in the document template. When data is sent to the API endpoint, it generates a document and sends it to configured delivery locations. If no deliveries are configured, it returns a secure file URL to download the generated document.

- Data is submitted as JSON, with keys matching the template's merge field tokens.
- Supports nested data structures and arrays (e.g., line items in invoices).
- The secure download URL is valid for 24 hours by default, customizable under Data Retention Preferences. Document generation downloads the returned file immediately and provides it as a downloadable result. The existing `fileUrl` and `fileName` metadata outputs remain available. A renewal API is not documented publicly, so downloading an expired provider URL requires generating the document again.
- Options to receive the generated document as a file in the response or as a URL.

### Folder Management

Docupilot lets you organize all your templates by categorizing them into customized folders. The API allows creating, listing, updating, and deleting folders.

- If you delete a folder, templates inside that folder will be moved automatically to the Home folder.

### Document Deliveries

Generated documents can be automatically delivered to various destinations. Supported delivery types include: Email, Webhook, eSignature, SFTP, Dropbox, Google Drive, OneDrive, DropboxSign (formerly HelloSign), DocuSign, SignNow, Xodo Sign (formerly Eversign), Signable, Yousign, Amazon S3, Azure Blob, and Box Drive.

- Multiple deliveries can be configured per template.
- Deliveries are triggered automatically upon document generation.

### eSignatures

Docupilot has a built-in eSignature feature that allows seamless delivery of documents for signing right after generation. Docupilot supports Advanced Electronic Signatures (AES), which comply with legal standards and include added verification, audit trails, and signer authentication.

- Customizable eSignature fields can be placed directly into templates using special placeholder tokens that define where and how each signer interacts with the document.
- Reminder settings allow automated follow-ups with recipients, including configurable expiry, first reminder timing, and reminder frequency.
- Documents are organized as "envelopes" that include the document(s) sent for signing, each with a unique identifier for tracking.
- An audit trail document records the activity log of all actions on an envelope (sent, viewed, signed, completed/declined, etc.).

### Bulk Document Creation

Documents can be generated in bulk from templates, useful for mass document creation scenarios.

### Content Library

Docupilot provides a content library for reusable content snippets that can be referenced across templates.

## Events

`document_generated` reports completed merges from templates with a [WebHook delivery](https://help.docupilot.app/deliveries/webhook) configured. A user with permission to edit each template's deliveries must set it up. No changes are needed to the existing API key and secret.

1. Complete callback setup with the same Workspace ID as the connection and a fresh random 64-character hexadecimal delivery token. Complete this before saving or testing the URL.
2. On each template, open **Deliveries → WebHook** and set the provided URL. Under **Headers**, set `X-Docupilot-Delivery-Token` to the delivery token, `X-Docupilot-Workspace-Id` to the Workspace ID, and `X-Docupilot-Generation-Id` to a merge variable (for example `{{generation_id}}`).
3. Pass a unique generation ID for each merge, unique across watched templates in the workspace; reuse it for delivery retries of that merge. Remove the template's WebHook delivery to stop it.

Docupilot POSTs `multipart/form-data` containing `file` and `file_name`. The event validates the configured headers and emits `document.generated` with just metadata, for example `{ "workspaceId": "my-workspace", "generationId": "order-8841", "fileName": "Invoice.pdf" }`. Workspace and generation ID identify a redelivery. The 2 MiB limit includes multipart overhead. This delivery does not provide a signed timestamp or a documented replay/retry guarantee; outage recovery is not available.

Docupilot also offers [workspace webhook events](https://help.docupilot.app/settings/configure-webhook-events) for signatures and failed workflows. These are separate from template deliveries. Their event schemas are available through the workspace UI; this integration does not subscribe to them.

## Current User

`get_current_user` reads the connected user from the documented account endpoint.

## Sources

- [API overview and authentication](https://help.docupilot.app/developers/api-overview)
- [Document generation options and response envelope](https://help.docupilot.app/create-document/api-and-webhook-integration)
- [Developer capabilities](https://www.docupilot.com/document-automation-api)
