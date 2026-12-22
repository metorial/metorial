# Extracta.ai API Specification

## Overview

Extracta.ai (Extracta LABS) is an AI-powered document data extraction and classification service. It specializes in turning unstructured documents into structured, actionable data, processing a wide range of documents both structured and unstructured, including PDFs, Word documents, text files, and scanned images (PNG, JPG) using OCR technology where necessary. The technology supports up to 27 languages.

## Authentication

Extracta.ai uses **API key-based authentication** via Bearer tokens.

To begin using the Extracta LABS API, you'll need to obtain an API key. This key is unique to your account and serves as the credential for accessing the API.

**How to obtain an API key:**

1. Visit https://app.extracta.ai to sign up for an Extracta account.
2. Once your account is set up, log in and navigate to the /api page on the dashboard. Here, you'll find the option to generate a new API key.
3. Your new API key will be displayed once generated. Make sure to copy and store it in a secure location.

**Usage:** Include your API key in the header of each request as a Bearer token:

```
Authorization: Bearer <Your_API_Key_Here>
Content-Type: application/json
```

The base URL for all API requests is `https://api.extracta.ai/api/v1`.

Regenerate your API key if you suspect it has been compromised. You can do this from the same /api page where you generated it initially.

## Features

### Data Extraction

Create and manage extraction templates that define which fields to extract from documents. Initiates a new document extraction process. This endpoint allows you to define an extraction with specific fields, options, and configurations. Once created, you can use the returned extractionId to upload files for processing.

- **Custom fields:** Define fields to extract using `string`, `object`, and `array` types. Each field has a key, description, and optional example value. Fields support nested objects and arrays for complex document structures (e.g., line items on an invoice, parties in a contract).
- **Language:** Specify the document language for accurate extraction. Supports up to 27 languages.
- **Processing options:**
  - `hasTable` — enables table analysis and extraction.
  - `hasVisuals` — enables detection and extraction from charts, graphs, and diagrams.
  - `handwrittenTextRecognition` — enables OCR for handwritten text.
  - `checkboxRecognition` — detects checkbox states (checked/unchecked).
  - `longDocument` — optimized processing for very large or complex documents.
  - `splitPdfPages` — treats each PDF page as a separate extraction unit (useful for multi-page documents where each page is a separate record).
  - `specificPageProcessing` — processes only a specified range of pages from a PDF, with `from` and `to` mapped to the API's nested `specificPageProcessingOptions` object.
- Extractions can be viewed, updated, and deleted after creation.

### File Upload and Processing

Upload files to an existing extraction for processing. Files are processed in batches. Supported formats include PDFs, Word documents, text files, and scanned images (PNG, JPG).

- Files are associated with an extraction via its `extractionId`.
- Results can be retrieved per batch after processing completes.

### Document Classification

Extracta LABS specializes in extracting structured data from any type of document. The Document Classification API automatically assigns documents to predefined categories based on their content.

- Users define **document types** with a name, description, and a list of unique/keywords to guide classification.
- Each document type can optionally be linked to an existing extraction template (`extractionId`) to automatically extract structured data upon classification.
- Supports creating, viewing, updating, and deleting classifications, as well as deleting selected batches or files without deleting their classification template.
- Files can be uploaded and results retrieved similarly to the data extraction workflow.

### Pre-built Document Templates

Extracta.ai provides ready-to-use extraction templates for common document types:

- Resumes / CVs
- Contracts
- Business Cards
- Emails
- Invoices
- Receipts
- Bank Statements

These serve as starting points and can be customized.

### Credit Management

The API provides an endpoint to check remaining account credits, enabling usage monitoring.

## Triggers

Enable the `extraction_batch_finished` callback and select an `extractionId`
in the `extraction_batches` group. Use your Extracta.ai Bearer API key; use
View Extraction to verify the selected template. The first poll records
running batches and ignores already-finished ones. Later polls run every 15
minutes and emit once when the template API reports a batch is `finished`.
`finished` describes the batch, not the success of each file. Use Get
Extraction Results with the event's IDs for file-level results.

Example: `{ "extractionId": "extractionId", "batchId": "batchId", "startedAt": "2023-11-07T17:01:06.649Z", "status": "finished", "fileCount": 3, "origin": "api" }`.
The event ID is the extraction-and-batch ID pair. Polling overlaps an hour of
batch start times and continues watching known pending batches. A template that
has never run may omit its batch map; a `has batches` response without one, or
any other invalid shape, fails the poll without advancing its checkpoint.
A tracked batch missing from a valid map stays pending for 24 hours from the
first observed omission. Reappearance clears that timer. Completions drain
in chunks of up to 2,000 per poll without advancing past the drain window.
The checkpoint holds up to 10,000 pending entries and 1,000,000 bytes. It keeps
up to 10,000 exact recent completion IDs. If that journal fills or reaches the
byte budget, the oldest completed positions are compacted into a
`(startTime, batchId)` cursor so the drain can continue. Tracked pending batches
can still complete behind that cursor, and later positions remain eligible
within the overlap. In a dense window, a previously unseen batch first
returned at or behind the compacted cursor can be missed, as can batches first
returned after the overlap or after their pending retention window expires.
If pending entries alone cannot fit the checkpoint, the poll fails without
advancing it.

See [View Extraction](https://docs.extracta.ai/data-extraction-api/api-endpoints-data-extraction/2.-view-extraction).
The [provider's webhook](https://docs.extracta.ai/data-extraction-api/webhook)
does not sign its event name. File failures, edits, and approvals are not
exposed by this trigger.
