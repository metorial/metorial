# Memberspot integration specification

Manage members, offer access, learning progress, custom properties, and exam results through the Memberspot REST API.

## Authentication

Create an API key in Memberspot **Settings > API keys** (`/settings/apikeys`). Requests send it in the `X-API-KEY` header. API operations use `https://api.memberspot.de/v1`; the connected-school identity endpoint is `GET https://api.memberspot.de/api-auth`.

API keys do not use OAuth or token refresh. Endpoint availability can depend on your account entitlement; check with Memberspot if a request is denied.

## Discovery and member workflows

- `get_school` returns the school associated with the API key, preserving the provider response without inventing identity fields.
- `list_users` returns one page of users, optionally filtered by offer, course, and active state. A course filter populates that course's progress. Pass `nextPage` as `lastLoadedId` to continue; `pageLength` is between 1 and 100.
- `find_user` finds a member by email. A missing member returns a clear error because the tool's user output is an object.
- `grant_access` creates a member if needed and grants an offer. Discover offer IDs with `list_offers`; provide the order ID used to track access.
- `manage_access` activates or deactivates access by offer or order. `delete_access` removes the matching assignment by omitting the API's `active` property. Offer scope affects all matching offers; order scope affects all accesses with the same order ID for that member.
- `set_offer_expiration` sets an ISO 8601 expiry date for a user's offer, or removes it when the date is omitted or null. Find user UIDs with `find_user` or `list_users`.
- `delete_users` permanently deletes members using between 1 and 10 email addresses. Unknown users are ignored. The provider's raw response is retained; a scalar acknowledgement is also exposed under `result.status`.

## Courses, exams, and custom properties

- `list_courses` discovers course IDs, names, types, and available descriptions.
- `get_course_progress` returns the provider's full progress response for a specific course or one page across courses. For list calls, use `pageLength` and `lastLoadedCourseId`; pass the response's `nextPage` cursor to continue. Provider progress metrics and optional timestamps remain unchanged.
- `enable_chapter_access` unlocks a chapter for a member. Discover course IDs with `list_courses`; obtain chapter IDs from course settings because the reviewed REST definition contains no chapter-list endpoint.
- `list_exams` discovers exam IDs and metadata. `get_exam_results` returns one page of submissions, including complete run records. Pass `nextPage` as `lastLoadedId` to continue; `pageLength` is between 1 and 100.
- `manage_custom_properties` lists property definitions when called without email or properties. To update a user, supply both email and at least one property. The public `propertyId` input maps to the API's `id` field. Definitions retain select options and other provider metadata.
- `get_login_token` generates a token valid for one hour. It exposes the provider's direct `loginUrl` when present. Treat tokens and login URLs as credentials.

## API behavior and limits

HTTP failures and invalid input combinations produce structured service errors. Requests have a 30-second timeout. The official definition documents a limit of four requests per second on user, progress, custom-property update, and exam-result endpoints; callers should pace requests and handle rate-limit errors.

Existing output field types remain intact. Paginated list tools expose optional cursors and preserve the complete response under `raw`; progress already returns the complete response. No tool downloads or generates files.

## Triggers

Enable the desired trigger on a school API-key connection. Polling uses the [published API](https://api.memberspot.de/api-json) at 15-minute intervals and reads up to 5,000 rows per group per poll; a larger list continues on the next poll, so its events arrive later. A failed poll publishes no partial results.

Polls in the same worker share a request queue for each API key. New requests start at least 260 ms apart (at most four per rolling second). Each worker can track up to 256 active key queues, each with a maximum of 16 pending starts; a full queue causes the poll to fail for retry. Other workers and direct API calls do not share this local queue, so provider `429` responses still propagate for normal retry.

| Trigger | Selection | Output and identity |
| --- | --- | --- |
| `member_created` | None | User ID, email, name, and creation time. ID combines the user ID and creation instant. |
| `exam_completed` | Exam ID from `list_exams` | Exam, course, chapter, lesson, user, and attempt IDs plus completion time, score, and pass result. ID combines exam, user, and attempt IDs. |
| `course_progress_changed` | Course ID from `list_courses` | User/course IDs, email, previous and current completed/available lesson counts, observation time, and provider update time when present. Stable IDs identify each observed change in the connection's course snapshot. |

For example, `exam.completed` can return `{"examId":"exam1","courseId":"course1","chapterId":"chapter1","postId":"post1","userId":"user1","runId":"run1","email":"member@example.com","endedAt":"2026-12-21T21:59:00Z","passed":false,"pointsScored":0,"possibleScore":100}`.

The first member or exam poll only records a starting point. Later polls include the hour before the previous complete scan began, but nothing from before that starting point. Overlapping scans use the same event IDs. Outages or records that become visible after this window can miss activity; deleted users and reset exam attempts cannot be recovered. The course poll requires saved polling state and baselines on the first successful scan. It compares available values between snapshots: new or missing rows and timestamp-only changes do not emit. Progress is kept for at most 20,000 members of a course; members beyond that are not watched. If a visible user row omits progress or either count, the poll keeps the last known counts and emits nothing for that row. Changes between scans can be missed, and lesson counts do not represent SCORM completion or access changes.

[Memberspot advertises webhooks](https://www.memberspot.de/en/features/integrationen-und-sicherheit), but its public REST definition supplies no webhook registration or callback-verification contract. These triggers do not configure webhooks.

## Official reference

[Memberspot API documentation](https://api.memberspot.de/api) and its [published OpenAPI definition](https://api.memberspot.de/api-json) cover the implemented routes, request DTOs, response DTOs, authentication, and pagination.
