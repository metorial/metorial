# Agenty Integration Specification

## Overview

Agenty is a cloud-based SaaS platform for automated web data extraction, web scraping, website change detection, and web crawling. It provides agents for data scraping, text extraction, text classification, OCR, categorization, change tracking, and sentiment analysis to help convert unstructured data into structured, machine-readable data. It also offers a browser automation API for repetitive web-based tasks, including scraping content, capturing screenshots, generating PDFs, and executing custom Puppeteer/Playwright functions.

## Authentication

Agenty uses API key-based authentication. Once logged in, go to the Settings page and then the API keys page to get your API key token.

The API key can be provided in one of two ways:

1. **Query parameter**: Append `apikey=xxxxxxx` to each API request URL.
2. **Request header**: Add the header `X-Agenty-ApiKey: {Your Key Here}` on each request.

The root endpoint of the Agenty API is `https://api.agenty.com/v2`.

The API supports managing multiple API keys per account — you can create, reset, update, and delete API keys through the API keys management endpoints. This allows generating separate keys for different use cases or team members.

## Features

### Agent Management

Create, retrieve, clone, and delete scraping agents. Agents can initially be created using the Chrome extension and then modified via the API or the scraping agent editor at cloud.agenty.com. Scraping agents can be configured with options for JavaScript rendering, CSS selectors, JSONPath queries, regex patterns, pagination handling, and detail page navigation.

### Web Scraping

The web scraping API is asynchronous and handles automatic proxy rotation, headless browsers, and captcha solving, with advanced configuration like pagination, fail-retries, and login to extract any number of fields. You can provide URLs manually, attach a list, or chain the output of another agent as input. Extracted data can be exported in formats like JSON, CSV, or TSV.

### Website Change Detection

Monitor web pages for content changes on a schedule. You can select specific areas of a page to watch, configure keyword monitoring for specific terms appearing or disappearing, capture full-page screenshots with highlighted differences for visual comparison, and receive alerts when changes are detected. Scheduling can range from every 5 minutes to daily, or via custom CRON expressions.

### Job Management

Start and stop scraping/monitoring jobs, check job status, retrieve job results and logs, and export job results. After starting an agent job, its progress can be tracked, including job status, total inputs processed, and progress percentage.

### Scheduling

Agents can be started manually or scheduled to run automatically on a particular time or day. Schedules can be created and deleted via the API.

### Input Management

The Inputs API manages the input configuration of a particular agent — you can add input URLs, attach a list, or set a source agent reference as input. This enables chaining agents together, where one agent's output feeds into another's input.

### Lists Management

Create, read, update, and delete reusable lists of URLs or data that can be attached to agents as input sources. Lists are useful for managing large sets of URLs across multiple agents.

### Team Management

You can invite team members to join your account with role-based security. Roles include Admin, Manager, or Viewer, defining the level of access to your account, its settings, projects, agents, and data.

### AI-Powered Extraction

Extract data from websites automatically with AI or build web scraping agents for bulk URL scraping. The AI extraction can auto-detect and extract structured data such as product listings, job postings, and SEO metadata from given URLs without manual selector configuration.

### Browser Automation

Perform browser-based tasks such as capturing screenshots, generating PDFs from URLs, retrieving rendered HTML content, and executing custom Puppeteer or Playwright scripts.

## Events

Enable **Job Finished** using an Agenty API key that can list account jobs.
It reads `GET /v2/jobs` every 15 minutes; no Agenty workflow setup is needed.
The [Jobs API](https://agenty.com/docs/jobs-api/90#get-all-jobs) documents
`completed` and `stopped` records. The event type is `job.completed` or
`job.stopped`, deduplicated by the provider job ID. Example output:

```json
{
  "jobId": "3689527",
  "agentId": "lmqdjwd972",
  "status": "completed",
  "finishedAt": "2022-01-10T10:20:01Z"
}
```

Only jobs finishing after monitoring starts are eligible. Each poll reads up
to the 5,000 newest jobs (five pages of 1,000, newest created first); older jobs
are not checked. A scan that returns inconsistent offsets, shows job-list
counts changing, or repeats a job fails without advancing the checkpoint. Offset pagination is not an
atomic snapshot. Polling overlaps the previous successful check by 30 minutes
to account for late records and retains deduplication markers across that
window. Jobs removed before a read or backdated beyond the overlap can be
missed. Other statuses and records without a finish timestamp are not emitted.

The separate [Agenty webhook workflow](https://agenty.com/docs/webhook-integration/109)
sends result batches (1,000 records by default, up to 2,500) when jobs complete.
It does not document a signing or verification protocol. Job Finished uses
authenticated status reads and does not send results or modify that workflow.

## Registered tool additions

`list_list_rows` retrieves paginated list rows and their `_id` identifiers.
`manage_list_row` retrieves, updates, or deletes one list row. Existing
`manage_list` remains responsible for list discovery, list metadata, and bulk inserts.

Screenshot, PDF, HTML, and job export tools prepare downloadable files. Their
existing response fields remain available for compatibility. Signed job exports
are renewed on every later download because the provider does not document a TTL.

The integration retains the documented v2 API and browser.agenty.com API.
Agenty's newer AI documentation uses a different browser base URL and UNIX CRON;
confirm the target account's API generation before changing those connection details.
