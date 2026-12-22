# Docsumo Integration Specification

## Overview

Docsumo is an AI-powered intelligent document processing (IDP) platform that enables automated data extraction from various document types such as invoices, bank statements, tax forms, insurance documents, and more. It provides pre-trained AI models for structured data capture, document review and validation tools, and analytics capabilities.

## Authentication

Docsumo uses API Key authentication. The API key is passed in the HTTP request header using the `X-API-KEY` header.

Alternatively, the key can be included as an `apikey` header in requests.

**Obtaining an API Key:**

Navigate to "Settings" in your Docsumo account, then select "Integrations." In the Integrations section, you'll find your API key — simply copy it.

The API key is different for test and production mode.

**Base URL:** `https://app.docsumo.com`

**Example header:**

```
X-API-KEY: <your_api_key>
```

The API key can also be retrieved from `https://app.docsumo.com/settings/webhook-api/`.

## Features

### Document Upload & Processing

Upload documents for AI-powered data extraction. Files need to have a document type assigned. Pre-trained models (if available) for that document type are used to capture key-value pairs and tabular data. Supports file uploads from local storage, URLs, and base64-encoded content. Supported file types include JPG, JPEG, PNG, TIFF, and PDF. Custom metadata and user-defined document IDs can be attached during upload.

### Data Extraction

Retrieve structured extracted data from processed documents, including key-value fields and table/line-item data. Specialized analytics are available for certain document types, including bank statement analytics and MCA (Merchant Cash Advance) analysis.

### Document Management

List, view details, delete, and manage documents. Documents can be organized into folders, moved between folders, and split. A review URL can be generated for each document to allow human review and validation in the Docsumo web interface. Document processing requests cannot be canceled once submitted.

### Document Types & AI Models

Access pre-trained AI models from Docsumo's AI Model Hub covering various document categories: bank statements, invoices, bills of lading, utility bills, passports, driving licenses, ACORD insurance forms, tax forms (W2, W9, 1040), cheques, payslips, brokerage statements, and more. You can also train custom models or fine-tune existing ones on your own data.

### Document Review & Validation

Update extracted field values, change document review status (e.g., approve or reject), and generate shareable review URLs. The platform supports field-level validation, confidence scores, and AI extraction reasoning.

### Case Management

Manage cases that group related documents. List agents, view case types and details, upload and update cases, run case workflows, and delete cases in bulk.

### Database Tables

Create and manage lookup/reference tables used in document processing. Add tables, insert rows, retrieve table data, update cells, and delete tables.

### AI Auto-Classification

Automatically classify uploaded documents into the appropriate document type using general or custom auto-classifiers.

### Document Splitting

Automatically or manually split multi-document files into individual documents with AI-powered split detection.

## Events

**Document Processed or Approved** (`document.processed`) supports Docsumo's
[Approved notification](https://docsumo.freshdesk.com/support/solutions/articles/88000032872-webhook-notifications),
including approvals with errors. Connect the API key for the mode to watch and
enable the event. Run **Get Account Info** on that connection with
`includeWebhookRecipient: true`, then enter its `userId` and
`webhookRecipientId` as User ID and Recipient ID during manual setup.
An administrator with access to
[custom webhook headers](https://support.docsumo.com/docs/salesforce-integration#step-3-configure-webhooks-in-docsumo)
must add the `x-custom-auth` header and use the exact receive URL from the
completed registration in **Settings > Integrations > Webhook & API** for
the matching mode. Finish setup before saving or testing the URL, then enable
the **Approved** notification. Do not overwrite an existing integration.

[Test and production](https://support.docsumo.com/docs/adding-a-document-type)
share user IDs but have separate keys and webhook settings. Each registration
binds one key, and a connection uses one manual registration. To watch both
modes, create separate registrations restricted to their respective
credentials. After rotating a key, redo its setup with the new recipient ID.
The recipient ID is not a credential and is not sent to Docsumo; do not enter
your API key as a webhook header.

Example output from the [document delivery format](https://docsumo.freshdesk.com/support/solutions/articles/88000032883-how-to-export-data-using-webhooks-example-zapier-):

```json
{
  "documentId": "dcb895ac06f248cdbaf348cb8bdeb2cf",
  "title": "Sample Invoice 4.pdf",
  "documentType": "invoice",
  "status": "processed",
  "modifiedAt": "2023-07-05T06:46:50+00:00",
  "approvedWithError": false
}
```

The connected user, document ID, status, and provider modification time form
the event ID. Identical notifications use the same event ID and are suppressed
for 24 hours. Docsumo does not document a signed delivery timestamp here. Keep
the header secret private. Other statuses and user notifications are not
supported. A document must still be readable by the connected key when the
event is delivered. Use Get Extracted Data for its current fields.
