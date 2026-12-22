# BugBug API capabilities

BugBug provides cloud test automation for web applications. This integration uses API v2 and a project API token from the Integrations page, API tab. Requests authenticate with `Authorization: Token <api-token>`. Public API access requires a paid plan.

The integration supports discovering tests, suites, profiles, and authorized projects; running tests or suites; reviewing and stopping runs; and downloading JUnit XML reports. Run profile IDs come from `list_profiles`; project IDs and names can be checked with `list_projects`.

Run requests send `testId` or `suiteId`, optional `runProfileId`, and optional variable overrides as a `variables` array of `{ key, value }` objects. Run creation and stopping return a state object whose `id` is exposed as the existing `testRunId` or `suiteRunId` output.

API v2 run results use `name`, `ended`, and `profileName`. The integration maps these to the existing test/suite name, `finished`, and `runProfileName` output keys. Duration remains a number of milliseconds; formatted provider durations are converted, with start/end timestamps as a fallback. Deleted tests or suites can leave run resource IDs null. Suite result counts are derived from the returned `testRuns`.

Metadata that the API does not always expose, including creation timestamps, favorite flags, profile variables, and browser configuration, is optional in tool outputs. No placeholder values are invented for absent fields. Test group IDs and nested steps are returned when the provider supplies their structured data.

JUnit downloads use the documented GET endpoints `/testruns/{id}/report/junit/` and `/suiteruns/{id}/report/junit/`. JSON and CSV report downloads are not advertised by this integration.

Official references:

- [Public API and token authentication](https://docs.bugbug.io/integrations/public-api)
- [API v2 Swagger reference](https://app.bugbug.io/docs/swagger/?version=v2)
- [API v2 machine-readable schema](https://app.bugbug.io/docs/schema/?version=v2)
- [Official SDK reference](https://app.bugbug.io/sdk/docs/index.html)

## Events

The `run_events` group supports `test_started`, `test_finished`, `suite_started`, `suite_finished`, `schedule_started`, and `schedule_finished`. Connect a [Business-plan API token scoped to one project](https://docs.bugbug.io/integrations/public-api) and enable callbacks. The integration checks [test](https://docs.bugbug.io/public-api-reference/test-runs), [suite](https://docs.bugbug.io/public-api-reference/suite-runs), and [schedule](https://docs.bugbug.io/public-api-reference/schedules) run history every 15 minutes. It does not use or require [unsigned alert webhooks](https://docs.bugbug.io/collaboration/alerts/sending-webhook).

Each trigger emits `projectId`, `resourceId`, `runId`, `status`, `timestampMs`, and `details` with the event type, project, resource, and execution. For example, a suite finish can return `{ projectId, resourceId: suiteId, runId: suiteRunId, status: "failed", timestampMs: 1774346730000, details: { eventType: "suiteFinished", ... } }`. The project, resource kind, run ID, and start/finish phase form the stable event ID. A start uses the provider’s `started` timestamp; a finish requires `ended` and a passed, failed, or error status. Raw run diagnostics and per-test result lists are not included.

The first poll establishes a checkpoint without backfilling past events. It looks back 24 hours for active runs to track and then keeps unfinished runs across polls. Runs outside that initial lookback, removed or unavailable run records, and changes BugBug exposes more than two minutes after their recorded timestamp may be missed. Polling requires durable checkpoints; a failed read or work limit does not advance the checkpoint. Schedule histories are read separately; a project with many schedules or unfinished runs is covered over several polls, so events can arrive later. Unusually deep history may still hit the polling read limit.
