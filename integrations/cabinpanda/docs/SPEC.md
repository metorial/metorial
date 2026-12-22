# CabinPanda Integration Specification

## Overview

CabinPanda is a data collection platform that enables users to create and manage online forms (standard, conversational, pop-up, scheduling, and backendless forms), collect submissions, and analyze form performance. It supports integrations with 2,200+ apps and offers features like form analytics and session recording.

## Authentication

CabinPanda uses **API Key (Bearer Token)** authentication.

- **Method:** Bearer token in the `Authorization` header.
- **Header format:** `Authorization: Bearer <API_TOKEN>`
- **Base URL:** `https://api.cabinpanda.com/api/v1/`
- **Accept header:** `application/json`

To obtain an API token, log in to your CabinPanda account and generate an API token from the account settings. The token is then passed as a Bearer token with each API request.

**Example request:**

```
GET https://api.cabinpanda.com/api/v1/profile
Headers:
  Authorization: Bearer your_api_token_here
  Accept: application/json
```

## Features

### Profile Management

- Retrieve the authenticated user's profile information.
- Useful for verifying API connectivity and retrieving account details.

### Form Management

- Create, update, delete, and retrieve forms programmatically.
- List all forms associated with the account or get details of a specific form by ID.
- Forms can include various field types (30+ available) and support multiple form styles including standard, conversational, pop-up, and scheduling forms.

### Submission Management

- Retrieve and review all submissions for a specific form.
- Enables processing, filtering, or exporting of collected form response data.

### Integration Management

- List, inspect, and delete integrations (e.g., webhook connections) configured on forms.
- Integrations connect form submissions to external services and apps.
- Integrations can be removed by ID when no longer needed.

### User Management

- Retrieve a list of all users associated with the account.
- Useful for managing team access and understanding account membership.

## Events

Enable `submission_created` with a [CabinPanda API token](https://api.cabinpanda.com/docs/docs/1-authorization)
that can read the form. Select the numeric ID returned by
[form discovery](https://api.cabinpanda.com/docs/docs/3-get-forms)
(`raw.id` in `list_forms`), not the form key used by other tools. This
uses the authenticated [paginated submissions endpoint](https://api.cabinpanda.com/docs/docs/8-form-submissions).
No webhook setup is required; CabinPanda's public API reference doesn't
document how to verify outbound webhook requests.

Polls run every 15 minutes with a one-minute publication delay. The first
poll establishes an activation time; polls recheck up to 15 minutes before
the last completed window without importing pre-activation submissions.
The checkpoint is bound to the form. A replaced token continues from the same
checkpoint.

A poll reads at most 20 pages (50 rows requested per page), with a 15-second
deadline and a 4 MiB limit per response. Larger histories resume across polls
without moving the completed time until the scan finishes. New submissions do
not restart the scan; a shrinking list or a changed page size does. Changes to
the list during a scan can hide a submission. The
checkpoint remembers up to 2,000 recent UIDs for deduplication; if more are
replayed, an event may repeat with the same ID. Submissions deleted before
reading or published after the overlap has passed may be missed.

`submission.created` delivers only IDs and the creation time. The submission
UID is the event ID. Example:

```json
{
  "formId": 1,
  "submissionId": 1,
  "submissionUid": "5d30b245-164c-4988-bc2d-17d9802d9156",
  "createdAt": "2019-10-14T12:03:11.000000Z"
}
```
