# Async Interview

This integration provides read-only access to interview jobs and candidate responses.

## Tools

- `list_jobs`: returns the job records provided by the API, including their identifiers.
- `list_interview_responses`: returns candidate details, job and interview-stage identifiers, submission timestamps, text answers, recording links, and attempts. An optional `jobId` filters the retrieved records locally; discover IDs with `list_jobs`.

## Connection

The existing API client uses `https://app.asyncinterview.ai/api` and a Bearer API token. It calls `GET /jobs` and `GET /interview_responses`. These routes and authentication behavior are retained for compatibility; the public provider pages reviewed do not document their request or response contracts.

An API token is required. Request failures and unexpected list payloads are reported as structured service errors.

## Scope and documentation

The provider's [pricing page](https://www.asyncinterview.ai/pricing/) advertises API access, interview downloads, and AI transcriptions. Its [help center](https://asyncinterview.io/help-center/) describes product workflows. Product capabilities do not establish an API endpoint contract.

This integration does not expose invitations, job mutations, downloads, or transcription retrieval. No current-user API endpoint was verified from the public official resources, so no identity tool is registered. Recording URLs are metadata returned by the response-listing tool.

## Interview events

Enable Interview Response Received (`interview.response_received`) with an
API token that can call the [interview list](https://app.asyncinterview.ai/docs/api).
The list is requested with the token as the whole `Authorization` value, as
documented, and with a Bearer token if that does not return the list.
For example, the event returns a stable opaque `responseKey`,
`jobTitle: "Software Engineer"`, `interviewTitle: "Technical Questions"`, and
`recordedAt: "2021-08-05T02:51:18+00:00"`. The event does not include
candidate contact details, recordings, or the share link. The published list
has no response ID; the response key is derived from the share link and
remains stable as long as that link is unchanged. Rows without a link
have no response identity and are not emitted.

Polling runs about every 15 minutes. The first check only records a starting point and reports
no responses. Later reads overlap to pick up delayed responses. The published
list has no paging or time filter, so each check reads the full list and
fails without advancing above 10,000 rows or 8 MiB. Deleted responses
cannot be recovered. The Zapier-specific webhook has no documented signing or
lookup contract and is not modified.
