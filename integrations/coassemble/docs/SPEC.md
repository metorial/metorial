# Coassemble API integration

Base URL: `https://api.coassemble.com/api/v1/headless`.

## Authentication

The recommended method accepts the full workspace API key and sends it directly in the `Authorization` header, without a Bearer prefix. Existing user-level keys use `COASSEMBLE-V1-SHA256 UserId=<userId>, UserToken=<token>`. The bearer method remains available for compatibility with existing connections; current workspace-key documentation does not recommend it.

[Errors and authentication guidance](https://developers.coassemble.com/errors) describes the workspace key format. [Release notes](https://support.coassemble.com/articles/release-notes-HcvM2zzVCE) confirm continued support for older user-level keys.

## Tools

- Courses: list, retrieve, read normalized content, duplicate, publish, revert, soft-delete, and restore.
- Embedding: issue a signed learner or author URL, with optional theme and learner profile fields. The existing URL route remains available; the provider marks it deprecated in favor of its newer embed API.
- AI generation: create a course using the current generation route. Optional audience, familiarity, tone, and screen count receive explicit defaults.
- SCORM: export a downloadable package in version 1.2 or 2004, dynamic or static. Export access requires the partner capability.
- Identities: list or retrieve a client/user; update client metadata, user metadata, name, avatar, or client association; delete identities with course ownership handling.
- Tracking: list course learner progress or soft-delete a learner's tracking, optionally scoped to a client. Outcome records remain available for reporting; hosted SCORM resume state and runtime logs are removed.

Course, user, and client lookup tools preserve the provider response fields. List pagination starts at page zero. Each list call returns the requested page; callers choose subsequent pages.

## Official references

- [Courses](https://developers.coassemble.com/api/courses)
- [Generation](https://developers.coassemble.com/api/generate)
- [Identities](https://developers.coassemble.com/api/identities)
- [Tracking](https://developers.coassemble.com/api/tracking)
- [Course Builder](https://developers.coassemble.com/embeddables/course-builder)
- [Course Player](https://developers.coassemble.com/embeddables/course-player)

- [Webhook delivery and event reference](https://developers.coassemble.com/webhooks)
- [Webhook management API](https://developers.coassemble.com/api/webhooks)

## Events

Enable the `events` callback using **Workspace API Key** (`COASSEMBLE:<workspaceId>:<secret>`). Registration and removal are automatic. A client-locked key receives only its client's events; a workspace-wide key also receives unscoped events. Older bearer and user API keys are not used to manage webhooks.

If creation times out or returns an unusable response, cleanup removes an endpoint only when the API confirms it is new and matches the exact callback URL. If cleanup cannot be confirmed, registration reports an error and does not remove existing or ambiguous endpoints.

The callback subscribes to supported events available from the API: `course.created`, `course.generated`, `course.commenced`, `course.completed`, `quiz.completed`, `quiz.failed`, `migration.progress`, and `migration.completed`. Migration events require a multi-course Classic migration batch. Browser embed messages are separate.

Example `course.completed` output: `{"eventId":"17fd9df8-c77a-4b7d-a281-267b74f8cbf3","deliveryId":"26fd9df8-c77a-4b7d-a281-267b74f8cbf3","workspaceId":1234,"testMode":false,"occurredAt":"2026-02-22T10:15:30.000Z","courseId":4321,"trackingId":8888,"data":{"course":{"id":4321},"tracking":{"id":8888}}}`. Output preserves the provider's nested `data`. Test events from actual activity have `testMode: true` and should not drive production actions. Manual diagnostics and unclassified legacy messages do not fire a trigger.

Coassemble expects a response within ten seconds and retries failures for about 8.5 hours. Event IDs use the signed body ID for deduplication; the provider's delivery ID is also available for troubleshooting. The receiver accepts signed timestamps up to nine hours old to accommodate retries; manual replays signed with older timestamps are not accepted.
