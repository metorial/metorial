# Workable capability specification

## Overview

Workable is a talent acquisition and HR platform that provides applicant tracking (ATS), recruiting, and employee management capabilities. It allows companies to manage job postings, track candidates through hiring pipelines, and handle employee data and time-off requests. The API (currently v3) exposes recruiting and HR data for integration with external systems.

## Authentication

Workable supports three authentication methods:

### 1. API Access Token (API Key)

You can access, manage, and extract recruiting data from your Workable account by generating API access tokens. To generate or revoke access tokens for your account, you must be an Admin user in Workable.

- Navigate to **Settings > Integrations > Apps** and click "Generate new token."
- Add a name for your token, select the token's expiration from the dropdown (available options: 30 days, 90 days, 6 months, 1 year, 2 years), and select which scope(s) will be enabled for this token.
- The token is passed as a Bearer token in the `Authorization` header.
- Workable requires a user-specific subdomain for the API base URL. The base URL format is `https://{subdomain}.workable.com/spi/v3/`.

Available scopes include:

- `r_jobs` — Read access to jobs
- `r_candidates` — Read access to candidates
- `w_candidates` — Write access to candidates
- `r_employees` — Read access to employees

Scopes prefixed with `r_` grant read access, while `w_` grants write access.

### 2. OAuth 2.0 (Authorization Code Flow)

Official partners can access Workable API endpoints through OAuth 2.0, utilizing the Authorization Code flow. In this scenario the Partner should be authorized beforehand by Workable and get a `client_id` and `client_secret` which he should use for onboarding users.

- **Authorization URL:** `https://www.workable.com/oauth/authorize`
- **Token URL:** `https://www.workable.com/oauth/token`
- **Revoke URL:** `https://www.workable.com/oauth/revoke`
- Scopes are specified in the authorization URL, e.g., `scope=r_jobs+r_candidates+w_candidates`.
- The refresh token flow returns a new pair of `access_token` and `refresh_token`. Access tokens expire after 7200 seconds (2 hours).
- OAuth credentials (`client_id` and `client_secret`) must be obtained by applying to become an official Workable partner.

### 3. Partner Token

The Partner Token is an authorization token used specifically for an integration. Unlike the Access Token, the Partner Token allows you to only use the endpoints associated with the scopes your application needs. Partner tokens are only available to official Workable partners.

## Features

### Account & Team Management

Retrieve account information, list and manage hiring team members (with roles and permissions), manage recruiters, and view pipeline stages. You can also manage requisition data including fields, approval status, and workflow. Admins can invite members, update access levels, and deactivate or restore members.

### Job Management

Access job listings with details such as title, department, location, state (draft, published, closed, archived), and salary. Retrieve job-specific application forms, custom questions, custom attributes, pipeline stages, and assigned team members. Jobs can be filtered by state, creation date, and update date.

### Candidate Management

Manage your candidates by fetching candidates, extracting detailed candidate info, creating candidates, and updating candidates. Perform actions such as copying candidates between jobs, relocating, moving between stages, disqualifying, and reverting disqualification. Add comments, ratings, and tags to candidate profiles. Answers to custom questions and custom fields are included in candidate detail responses.

### Requisition Management

Create, update, list, approve, and reject requisitions. Requisitions support custom fields and workflow-based approval processes.

### Offer Management

Retrieve offer details for candidates and approve or reject offers through the API.

### Department Management

Create, merge, or delete departments. List departments and legal entities associated with the account.

### Employee Management (HR)

List employees, get information about a specific employee, create a specific employee, update a specific employee, and get documents about a specific employee. Manage employee fields and upload employee documents. Access work schedules configured for the account.

### Time Off Management

Retrieve time-off categories, create and list time-off requests, and view time-off balances for employees.

### Scheduled Events

Retrieve a collection of scheduled events (e.g., interviews). Optional query parameters include type, candidate_id, job shortcode, member_id, date range, and context. The response includes event details such as title, description, type, start/end times, cancellation status, associated job, members, candidate, and conference details.

### Activity Feeds

Retrieve activity logs for both jobs and individual candidates, providing an audit trail of actions taken during the recruiting process.

### Custom Careers Page

Build a custom careers page using Workable's API by fetching job listings and displaying them on your website. Public endpoints are available that don't require authentication for listing published jobs, locations, and departments.

## Events

Enable `candidate_created` in the `candidate_events` group using `r_candidates`
access. It reads the [candidate list](https://workable.readme.io/reference/job-candidates-index)
every 15 minutes, with a two-minute indexing delay. Candidate ID is both the
event ID and the deduplication key. Example output:

```json
{"candidateId":"candidate-id","accountSubdomain":"example","candidateName":"Alex Example","createdAt":"2026-12-01T10:00:00Z","stage":"applied","jobShortcode":"EXAMPLE"}
```

Activation does not backfill. Each closed creation window covers at most one
day; each poll reads up to 8 pages (100 records per page), which stays within the
[API rate limit](https://workable.readme.io/reference/rate-limits) of 10 requests
per 10 seconds for access tokens. Completed page
batches keep the same window and save the next cursor until the window closes.
Workable's [oldest-first order](https://workable.readme.io/reference/whats-new-in-v3)
lets the poll stop at rows newer than that window. Failed reads leave the
most recent saved cursor unchanged. Continuations require a valid provider
cursor; the last 40 are retained to detect repeats. Records removed before
polling or indexed after their time window closes may be missed. Candidate
stage reflects the time of the read. The [webhook protocol](https://workable.readme.io/reference/webhook-subscriptions-candidates-employees)
requires the account token or OAuth client secret for verification; this
callback does not copy either credential into the receive endpoint.
