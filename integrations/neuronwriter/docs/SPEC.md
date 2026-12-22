# NeuronWriter Integration

API reference: [NEURONwriter API guide](https://neuronwriter.com/faqs/neuronwriter-api-how-to-use/).

## Overview

NeuronWriter is a content optimization tool that uses semantic SEO and NLP algorithms to analyze top-performing content and provide actionable recommendations for keyword usage, content structure, and readability. It offers AI-assisted writing capabilities, competitor analysis, and content scoring to help users create search-engine-optimized content.

## Authentication

NeuronWriter uses API key authentication. Each request to the API must include the `X-API-KEY` HTTP header with the user's Neuron API key.

To obtain an API key:

1. Log into your NeuronWriter account, click your profile icon > "Profile" > "Neuron API Access", and click "Generate New API Key" and copy it.

This feature requires a Gold plan or higher.

**Base URL:** `https://app.neuronwriter.com/neuron-api/0.5/writer`

All API methods use POST requests unless specified otherwise.

Some operations also require a **Project ID**, which can be found in the project's URL (e.g., `https://app.neuronwriter.com/project/view/{ProjectID}/optimisation`).

## Features

### Project Management

List all projects within the account, including their name, language, and associated search engine. Projects serve as the organizational unit for grouping keyword queries.

### Query Creation and SEO Recommendations

Add new queries in bulk and retrieve share URLs, and integrate NeuronWriter recommendations into your content generation process. When creating a new query, you specify a project, keyword, search engine (e.g., `google.co.uk`), and content language. After creating a new query, it usually takes around 60 seconds until recommendations are prepared.

Recommendations include:

- **Content metrics:** Target word count and readability scores based on SERP median values.
- **Term suggestions:** Recommended keywords and phrases for title, meta description, headings (H1, H2), and body content, with usage frequency ranges based on competitor analysis.
- **Entity recommendations:** Relevant named entities with importance and relevance scores.
- **Content ideas:** Suggested questions (autocomplete suggestions, People Also Ask, and questions extracted from competing content).
- **Competitor data:** SERP competitor URLs, titles, and content scores.

Configurable parameters include keyword, language, search engine, and project. Results can be filtered by status, source, creation date, tags, and other criteria.

### Content Management

- **Retrieve content:** Fetch the last saved content revision (HTML, title, meta description) for any query, with the option to include autosave revisions. The original HTML remains available in the response alongside a downloadable HTML file.
- **Export content:** Download the saved HTML with revision metadata for editing or publishing.
- **Import content:** Update editor content for a query by providing raw HTML or a URL to auto-import from. Optional parameters allow specifying the title, meta description, and HTML container selectors (id or class) for URL imports.

### Content Evaluation

Evaluate content against NeuronWriter's SEO scoring without saving it. Accepts the same inputs as content import (HTML or URL) and returns a content score indicating optimization level.

- Useful for validating content before publishing or for scoring externally generated content.

### Shareable URLs

When a query is created, NeuronWriter returns multiple access URLs:

- A direct query URL for account holders.
- A share URL with edit and save access.
- A read-only preview URL.

These enable collaboration with writers or clients who may not have NeuronWriter accounts.

## Events

Use your Gold-or-higher API key and choose a project from your account. `query_created` reports new queries; `query_ready` reports when their analyses are ready. The integration checks the project every 15 minutes using the [official API guide's `/list-queries` method](https://neuronwriter.com/faqs/neuronwriter-api-how-to-use/). The first check establishes the starting time; it does not replay earlier queries.

An event includes `projectId`, `queryId`, `keyword` when supplied, `source`, `createdAt`, and `occurredAt`. For example, a `query.ready` event can contain `queryId: "a6d0fb2bf9a7a2be"` with `occurredAt: "2024-01-19T14:49:52+00:00"`. A query creation ID combines the project, query, event kind, and provider timestamp. Readiness is reported once per query, so later edits do not repeat it, and its ID contains the project and query. Polls overlap by 30 minutes to tolerate late visibility; events that disappear before polling or become visible after that overlap can be missed. Each check supports up to 5,000 rows per unpaginated list and does not advance the checkpoint when a read fails.

`content_revision_saved` uses the documented [`/get-content` method](https://neuronwriter.com/faqs/neuronwriter-api-how-to-use/). With the same Gold-or-higher API key, supply an accessible query ID from **List Queries**. Watch manual saves by default, or include autosaves. The first readable revision establishes the baseline; each 15-minute poll sees only the latest revision, so intermediate saves and revisions with indistinguishable timestamps are not replayed. The output contains metadata only: for example `queryId: "32dee2a89374a722"`, `revisionAt: "2024-01-19T14:49:52+00:00"`, `revisionType: "manual"`, and `title`. The event ID uses the query, revision timestamp and type; repeated reads of the same revision do not send a duplicate.
