# PDFMonkey Specification

## Overview

PDFMonkey is a PDF generation API that creates PDF documents from HTML/CSS templates populated with dynamic JSON data. It provides a dashboard for managing templates and a REST API for programmatic document generation. It can also generate images from templates.

## Authentication

PDFMonkey uses **API Key** (Bearer Token) authentication.

The first step is to get your API Secret Key, available on the My Account page in the PDFMonkey dashboard.

Your API Secret Key should be passed as an HTTP header named `Authorization` and be prefixed with `Bearer`.

Example:

```
Authorization: Bearer YOUR_API_SECRET_KEY
```

The API base URL is `https://api.pdfmonkey.io/api/v1/`.

If you have multiple PDFMonkey workspaces, make sure you're using the API key from the correct workspace.

No OAuth or additional scopes are required. A single API key per workspace provides full access to all API operations.

## Features

### Document Generation

Create PDF or image documents by specifying a template ID, a JSON payload of dynamic data, and optional metadata. A synchronous generation mode is available via a dedicated endpoint that waits for the generation to either succeed or fail before responding, as an alternative to the default asynchronous mode. Documents can be set to pending to immediately queue generation. Custom filenames can be set via the `_filename` key in the metadata object, password-protected PDFs via `_password`, and image generation options via `_type`, `_width`, `_height`, and `_quality`.

### Template Management

Create, update, retrieve, list, and delete templates using the API. Templates consist of an HTML body, SCSS styles, sample data, output type, PDF engine IDs, TTL, and settings for page layout (paper format, orientation, margins, headers/footers). Templates have separate published and draft versions, allowing changes to be previewed before publishing. Templates can be organized into existing folders and configured with available PDF engines.

### Document Retrieval and Management

Fetch document details including status, metadata, output type, download URL, and preview URL. Download URLs are valid for 1 hour; after that, fetch the document's details again to get a fresh URL. Documents can be updated, deleted, and downloaded once generation succeeds.

### Automatic Deletion (TTL)

Templates can be configured with a time-to-live (TTL) to automatically delete documents after a certain amount of time. Available TTL options include 5 minutes, 20 minutes, 1 hour, 1 day, 1 week, 1 month, 1 year, or no expiration, depending on the plan.

### Image Generation

In addition to PDFs, PDFMonkey can generate images from templates.

### Share Links

When a Document is successfully generated, it will expose a `public_share_link` property that will contain a URL pointing to the PDF file. The share links feature is only available for Premium plans.

### PDF Password Protection

Templates can be configured to generate password-protected PDF documents.

### PDF Engines

List available PDF engines before setting `pdfEngineId` or `pdfEngineDraftId` on templates. PDFMonkey recommends using the newest non-deprecated engine for current template workflows.

### Current User

Retrieve information about the authenticated user/account, including available document quota and current plan details.

## Events

The `document_generation` group supports `document_generated` (`documents.generation.success`) and `document_generation_failed` (`documents.generation.failure`). In the target workspace’s **Webhooks** dashboard, create an endpoint with the supplied HTTPS URL and choose either or both event types. Supply the workspace ID and this endpoint’s Signing Secret in setup. Your connection’s API key must have access to that workspace. Finish setup before testing and remove the endpoint in PDFMonkey when no longer needed.

Example output:

```json
{
  "workspaceId": "d6b4e8f2-7a3c-4d1e-9f5b-2c8a1d3e6f90",
  "templateId": "2903f5b4-623b-4e10-b2e3-dc7e2e67ea39",
  "documentId": "a5e86d72-f5b7-43d4-a04e-8b7e08e6741c",
  "status": "failure",
  "updatedAt": "2050-03-13T12:34:59.412+02:00",
  "filename": null,
  "outputType": "pdf",
  "failureCause": "Generation failed",
  "downloadUrl": null
}
```

The ID combines the workspace ID with the Svix message ID, which is stable across delivery retries. Only signed deliveries for the configured workspace are accepted. Leave channels empty for all documents or configure template/folder channels in PDFMonkey. The payload excludes document input data; download links expire after one hour. Quota warnings are not supported. Workspace access checks read up to ten workspace pages.

See the [PDFMonkey webhook guide](https://pdfmonkey.io/docs/generating-documents/webhooks/) and [Svix signing contract](https://docs.svix.com/receiving/verifying-payloads/how-manual).
