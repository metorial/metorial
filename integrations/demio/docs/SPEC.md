# Demio Integration Specification

Demio provides a public webinar API for event discovery, registration, session details, and participant reporting.

## Authentication

Connect with an API key and API secret from Account Settings > API. Every request sends the `Api-Key` and `Api-Secret` headers to `https://my.demio.com/api/v1`. Connection setup verifies these credentials using `GET /ping`.

## Tools

| Tool | API operation | Behavior |
| --- | --- | --- |
| `check_connection` | `GET /ping` | Verify API access and expose the sandbox indicator when provided. |
| `list_events` | `GET /events` | List every event with its nearest representative session, optionally filtering upcoming, past, or automated events. Expose session ID, timestamp, timezone, and registration URL. |
| `get_event` | `GET /event/{id}` | Retrieve event details and all sessions. Optionally request only active sessions in a series. |
| `get_event_session` | `GET /event/{id}/date/{date_id}` | Retrieve one session's schedule and status. |
| `register_participant` | `PUT /event/register` | Register a person by event ID or registration reference URL and return their unique join link. An event ID can target a specific session; otherwise Demio uses the nearest active session. |
| `get_participants` | `GET /report/{date_id}/participants` | Retrieve a session's participants, attendance flags, statuses, and registration fields. Apply status filtering through Demio. |

Use `list_events` to discover event IDs and representative session IDs. Use `get_event` to discover the complete session list before registration or reporting. Participant query filters are `attended`, `did-not-attend`, `completed`, `left-early`, and `banned`. Spaced aliases `did not attend` and `left early` are accepted and converted to the query spelling; participant response statuses retain Demio's spaces.

Registration form fields can be supplied through `customFields` using each field's Unique Identifier. Event targeting, full name, and email use their dedicated inputs.

In `get_event`, an on-demand session has no fixed schedule. Its normalized time fields are omitted, while `eventDates[].raw` preserves Demio's explicit null values. The separate `get_event_session` endpoint reports that same session as running with a current-time timestamp; its formatted datetime still comes from the stored date and need not describe the same instant.

## Limits and Scope

Demio documents a limit of 180 requests per endpoint per minute and daily account limits of 100 API calls for trials or 5,000 for paying customers. This integration does not automatically retry registration requests.

The public API reference does not document account identity, event creation/update/deletion, file exports, or webhook registration endpoints. Join links and registration URLs are provider links, not generated files.

## Triggers

Select `eventId` and `dateId` from **List Events** and **Get Event** for
each enabled group. Both IDs are strings. `session_completion` polls
[`GET /event/{id}`](https://api-docs.demio.com/openapi.yaml) every 30 minutes
until the session is finished and never reads the participant report.
`session_activity` polls both the event and `GET /report/{date_id}/participants`
every 30 minutes using the connected API credentials.

| Trigger | Group | Event type | When it delivers |
| --- | --- | --- | --- |
| `webinar_registration_reported` | `session_activity` | `webinar.registration_reported` | A non-banned registrant is newly observed in the session report. |
| `webinar_finished` | `session_completion` | `webinar.finished` | The selected session is newly observed in Demio's `finished` state. |
| `webinar_attendance_reported` | `session_activity` | `webinar.attendance_reported` | The finished report shows a non-banned participant attended. |
| `webinar_no_show_reported` | `session_activity` | `webinar.no_show_reported` | The finished report marks a participant `did not attend` with `attended: false`. |

A completion output looks like `{"eventId":"86","dateId":"1575","eventName":"Product Walkthrough","scheduledAt":1790000000}`.
Participant events add `participant`, for example
`{"email":"jane.doe@example.com","name":"Jane Doe","attended":true,"status":"completed","custom_fields":[{"id":"company","name":"Company","value":"Example Inc."}]}`.
`scheduledAt` is the provider's Unix time in seconds, or `null` for an undated
session. IDs are stable by event type and session, plus a fingerprint of the
participant's normalized email for participant events.

Each group saves polling state and treats its first successful read as a
baseline. Activity tracks up to 5,000 distinct reported participants per
session. One activity callback can make 96 scheduled requests per day;
one completion callback can make up to 48 until the session finishes.
Trial accounts allow 100 total per day, so both groups together can exceed
that allowance. Activity removed before a poll cannot be recovered. No-shows
are not inferred from upcoming, running, or on-demand sessions. Neither group
provides real-time joins.

## Official Documentation

- [Current Public Demio API](https://api-docs.demio.com/)
- [Current official OpenAPI specification](https://api-docs.demio.com/openapi.yaml)
- [API limitations and custom field identifiers](https://help.demio.com/en/articles/4544025-api-limitations)
- [Session participant reporting](https://help.demio.com/en/articles/13676999-how-can-i-retrieve-participants-from-a-session-in-demio-using-the-api)
