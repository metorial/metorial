# Crustdata Integration Specification

## Overview

Crustdata is a real-time B2B data platform that provides programmatic access to company and people data via APIs. It offers firmographic data and growth metrics for companies worldwide, drawing from over 16 diverse datasets including LinkedIn headcount, Glassdoor, Instagram, G2, web traffic analytics, App Store reviews, Google Play Store data, and news sources. It primarily serves builders of AI SDRs, AI sales platforms, AI recruiting platforms, investment/due diligence platforms, and internal sales or marketing tools.

## Authentication

Crustdata uses token-based authentication. Authentication is handled by passing your API token in the request header.

The token is passed via the `Authorization` header in one of two formats observed in the documentation:

- `Authorization: Token <your_token>` — used across most API endpoints as seen in official docs
- `Authorization: Bearer <your_token>` — referenced in some contexts

Example:

```
curl 'https://api.crustdata.com/screener/company?company_domain=hubspot.com' \
  --header 'Authorization: Token $auth_token'
```

API tokens are obtained by signing up for a Crustdata account. Access to certain fields may be restricted based on your user permissions; requesting fields you do not have access to will return an unauthorized access error.

## Features

### Account Credits and Permissions

- `get_credit_balance` reads `GET /account/credits`, including recurring grant details and optional wallet/top-up balances. Nullable grant cadence and refresh dates are preserved.
- `list_endpoint_permissions` reads `GET /account/endpoints` with optional exact `path`, case-insensitive `category`, and `enabled`/`disabled` status filters. Results include field permissions, rate limits, and any account-specific prices returned by the provider.
- These free account reads use `Authorization: Bearer <api_token>` and `x-api-version: 2025-11-01` as required by the current API. Existing data tools retain their legacy `Token` authorization and `/screener/*` request contracts.

### Company Enrichment

Retrieve detailed information about one or multiple companies using their domain, name, or Crustdata ID. Enriched data includes headcount metrics, employer reviews, product reviews, web traffic, news articles, and more.

- Look up companies by domain, name, or Crustdata company ID.
- The `fields` parameter allows customizing the response by specifying exactly which fields to retrieve.
- Supports real-time crawling — if a company isn't in the database, the system can fetch the data in real-time from the web via the `enrich_realtime` parameter.
- Provides access to over 250 data points per company, including funding, investors, headcount growth, web traffic, job openings, SEC filings, and product reviews.

### Company Search and Screening

The Company Discovery API allows screening and filtering companies based on various growth and firmographic criteria using complex filters.

- Filter by attributes like headcount, headcount growth rate, total funding raised, industry, region, investment stage, and more.
- Filters support logical AND operations with operators such as equals, greater than, less than, and inclusion/exclusion.
- Useful for building targeted prospect lists, market scans, and ICP-based company discovery.

### People Enrichment

Enrich data on individuals from multiple public sources. Offers People Enrichment and Social Posts APIs.

- Works with minimal input — a social media URL, email, or name and company combination. Matching algorithms find the right person and return available data.
- Returns employment history, education, social profiles, skills, and contact information.
- Supports multi-profile enrichment in one call and auto-enrichment for profiles not immediately found within 30–60 minutes.

### People Search

Search for detailed professional profiles based on custom filters.

- Supports 20+ filters including current company, current title, location, function, seniority, company type, and recent job changes.
- Multiple filters can be combined using logical AND operations.
- Supports a `post_processing` parameter to exclude specific profiles or names from results, useful for deduplication in outreach workflows.
- Can find people who recently changed jobs within a specified timeframe (e.g., last 30 days).

### Job Listings

Delivers structured, real-time job data including full descriptions and company context.

- Returns 30+ data points per listing including full job descriptions, job category, openings count, workplace type, reposted flag, and company context.
- Supports 35 search filters in a single call — query by job title, category, location, workplace type, department, and company attributes.
- Filter by job locations to find listings in countries or regions a company hasn't previously hired in, useful for detecting geographic expansion.

### Social Posts

Retrieve and search social media posts from people and companies in real time.

- Access recent posts published by a specific person (via LinkedIn URL) or company, including post content, engagement metrics (likes, comments, shares), and profile data of people who interacted.
- Search posts by keyword to monitor competitor launches, hiring signals, or specific topics.
- Data is fetched in real-time with latency between 30 to 60 seconds.

### Web Search

A search API designed for AI agents that returns structured, entity-linked data from the web mapped to canonical company/person entities.

- Search for real-time public information such as press releases, blog posts, podcast appearances, funding news, and product launches.
- Analyze SERPs around target companies, sectors, or keywords to detect shifts in market sentiment.
- Results are returned as structured JSON suitable for direct integration into AI workflows.

### Watcher (Monitoring & Subscriptions)

Subscribe to live updates about people or companies based on custom criteria. Set watches, get notified via webhooks, and act on fresh data.

- Trackable events include job changes and promotions, new funding rounds, significant headcount growth or decline, new job listings for specific roles, and company or key executive social posts.
- Set criteria-based watches such as "Notify me when anyone with 'Revenue Operations' in their title switches companies" or "Tell me if X company posts a GTM role in Europe."
- Track job postings that contain certain keywords in the title or description in a specific location.
- Notifications are delivered via webhooks to your specified endpoint.

## Events

Enable **Batch Finished** using a Crustdata API token with access to
[List Batch Jobs](https://docs.crustdata.com/api-reference/batch-apis/list-batch-jobs-for-the-authenticated-account).
Create jobs in a Crustdata client with access to the relevant Batch endpoint;
this trigger only reads the authenticated account's job summaries. It polls
every 15 minutes using Bearer authentication. The event type is
`batch.completed` or `batch.failed`, deduplicated by the provider batch ID.
Example output:

```json
{
  "batchId": "48b676de-f0d1-4ae5-af52-4e021991efe6",
  "status": "completed",
  "entity": "person",
  "action": "search",
  "createdAt": "2026-06-12T12:02:00.220799+00:00",
  "completedAt": "2026-06-12T12:02:01.816021+00:00",
  "resultCount": 6
}
```

Only batches finishing after monitoring starts are eligible. Each poll
reads up to five pages of 100 jobs. Longer scans resume from the provider
cursor with the same time window; events can arrive over multiple polls.
Only the last successful page advances the time checkpoint. Scans are
bounded to the 50 newest pages (5,000 batches); older batches are not checked.
The scan repeats the last 30 minutes for late records, retaining deduplication markers until the full scan ends. An
unavailable history record or a record backdated beyond the overlap can
be missed. Pending and processing jobs do not emit events.

The [batch submit notification](https://docs.crustdata.com/job-docs/search/batch-search#skip-polling-with-webhooks)
is configured when the caller submits each job and includes a short-lived
download link. This trigger does not use or change that configuration,
create Watcher subscriptions, or deliver search results or download links.
See [Get Batch Job Status](https://docs.crustdata.com/api-reference/batch-apis/get-the-status-and-download-urls-for-a-batch-job)
for the provider's state definitions.
