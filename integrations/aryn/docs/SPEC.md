# Aryn Integration Specification

## Overview

Aryn is an enterprise AI platform for document parsing, data extraction, analytics, and search at scale on complex documents. Its core product, DocParse, segments and labels documents, extracts tables, and images, and does OCR – turning 30+ document types into structured JSON. It can be used to prepare complex, unstructured data for retrieval-augmented generation (RAG) applications, document processing workflows, extracting content from documents (like tables), and semantic search systems.

## Authentication

Aryn uses API key-based authentication. Users can retrieve their API key from the Keys tab in the Aryn UI, and can reissue a new API key or invalidate the current one.

The API key is passed as a Bearer token in the `Authorization` header:

```
Authorization: Bearer YOUR_ARYN_API_KEY
```

The API base URL is `https://api.aryn.cloud`. The SDK looks for Aryn API keys first in the environment variable `ARYN_API_KEY`, and then in `~/.aryn/config.yaml`.

No OAuth, scopes, or tenant IDs are required. A single API key provides access to all features available on the user's pricing plan.

## Features

### Document Parsing (Partitioning)

Upload a document to have it segmented and labeled into structured output (JSON, Markdown, or HTML). DocParse segments and labels documents, runs OCR, and extracts tables and images. It can return structured output in JSON or Markdown and provides labeled bounding boxes for titles, tables, table rows and columns, images, and regular text.

- **Supported formats**: Over 30+ file formats including PDF and Microsoft Office. Specifically PDF, DOCX, DOC, PPTX, PPT, and many more.
- **Output formats**: JSON (default) yields an array of partitioned elements; Markdown returns the document as a Markdown string; HTML returns the document as an HTML string.
- **Text extraction modes**: Configurable via `text_mode` with options: `auto`, `inline_fallback_to_ocr`, `ocr_standard`, and `ocr_vision`.
- **Table extraction**: Configurable table structure extraction mode to extract cell-level content from tables.
- **Image summarization**: When enabled, generates a summary of images in the document. Only available for Pay-As-You-Go users.
- **Property extraction at parse time**: Supports extracting key-value pairs from documents such as invoices, purchase orders, and contracts. Users can provide a schema describing properties to extract, or ask DocParse to suggest a schema.
- **Chunking**: Configurable chunking strategies with options for tokenizer, max tokens, merge-across-pages behavior, and strategy (e.g., `context_rich`).
- **Bounding box threshold**: Configurable confidence threshold for detecting bounding boxes, or set to `auto`.
- **Asynchronous processing**: Asynchronous APIs are available for parsing, useful for processing large document collections.
- **OCR language support**: Supports multiple OCR languages, with English as the default.

### Document Storage (DocSets)

Documents are automatically stored in DocSets after parsing. A DocSet is like a folder for processed documents, optimized to store and index the elements and metadata from each document. By default, documents go to a DocSet named `docparse_storage`.

- Users can create custom DocSets and specify which DocSet a document should be stored in during parsing.
- Pay-As-You-Go customers can opt out of storing documents.
- Parsed documents can be retrieved, including the original binary file.
- Documents can be listed, filtered, and inspected within DocSets.

### Metadata (Property) Extraction

Users can extract metadata (called properties) from documents in DocSets using GenAI. Properties are stored as key-value pairs and extracted using an LLM from all documents in a DocSet.

- Up to 15 properties can be extracted at once from the UI, or up to 100 at once using the API.
- Default values can be specified for cases where the LLM cannot find the requested information.
- This feature is available only for accounts on the Pay As You Go plan.

### Search

Users can search over their documents and associated metadata using Aryn's search API.

- Supports GenAI-powered metadata extraction for document enrichment, and vector and keyword search on documents and related metadata.
- Search can return results at the element (chunk) level or the document level.
- Supports property-based filtering in search queries.

### Deep Analytics Workspaces

Users can analyze document collections using a Deep Analytics Workspace. It supports multi-step queries that use a mix of database and LLM query operators, and provides a notebook-style experience to query, extract, summarize, and navigate document datasets.

- Features an agentic query engine with natural language queries.
- Users can inspect all aspects of query planning, each step in execution, citations, and edit and rerun queries as needed.

## Events

Events use the connected API key and region, polling every 15 minutes:

- `docset_events` → `docset_created` scans the [DocSet list](https://docs.aryn.ai/api-reference/docset/list-docsets).
- `document_events` → `document_added` scans the [document list](https://docs.aryn.ai/api-reference/document/list-docs) for one selected DocSet. Use `list_docsets` to find its ID.
- `partition_task_events` → `partition_task_finished` watches the
  [partition task list](https://docs.aryn.ai/api-reference/partition/list-async-tasks).
- `add_document_task_events` → `add_document_task_finished` watches the
  [add-document task list](https://docs.aryn.ai/api-reference/document/list-async-tasks-for-add-doc).

Storage events start after the first poll and overlap by one hour. Each
check reads up to ten pages and saves the next provider token when needed.
Only a completed scan advances its time checkpoint. A rejected token can
restart the same scan without replaying already reported IDs. Aryn does not
document stable ordering, snapshot consistency, cursor lifetime, or a
creation-time filter contract for these lists. New or deleted rows can
shift an in-progress scan; overlap helps, but rows removed before polling
or missed until after the overlap can be lost. Stable IDs are arrays
encoded as JSON: `[accountId, docsetId]` and `[accountId, docsetId, documentId]`.
Example `document.added` output:
`{"accountId":"account-1","docsetId":"docset-1","documentId":"doc-1","name":"report.pdf","createdAt":"2026-12-21T12:00:00Z","sizeBytes":123,"contentType":"application/pdf"}`.

The task-list feeds use the connection's existing bearer key and require
no task ID. They report `done`, `abort`, or `cancel` for tasks visible to
that key after the first snapshot. `done` is a terminal state, not a
guarantee that parsing succeeded. The lists have no completion timestamp,
cursor, or documented terminal-state retention. The guides describe
pending-task listings, so terminal states may never appear, especially for
fast jobs or during outages. This is a best-effort observation, not an
audit stream. An event ID combines task type, task ID, and terminal status;
seen IDs are retained while visible and for 48 hours after last observation.
For example:
`{"taskType":"partition","taskId":"aryn:t-47gpd3604e5tz79z1jro5fc","status":"done","observedAt":"2026-12-21T12:15:00Z"}`.
The add-document event also carries `docsetId` when Aryn supplies a concrete
path instead of the documented path template.

## Tool Coverage

The integration exposes synchronous parsing with downloadable JSON, Markdown, HTML, and extracted images; DocSet and document management; URL-based document ingestion; original source-file downloads; property extraction and suggestion; search; natural-language queries; plan generation; and execution of inspected logical plans.

The existing `run_query` tool always returns the original nonstreaming query response, preserving the query identifier and actual result value types. Aryn supplies summaries only through streaming; use `generate_query_plan` followed by `execute_query_plan` with `summarizeResult` enabled for summaries. That new tool collects all events and returns scalar streamed results as text because the provider does not supply type markers. Requests are buffered and have a five-minute timeout. Asynchronous task operations are available from the provider but are not exposed as tools here.
