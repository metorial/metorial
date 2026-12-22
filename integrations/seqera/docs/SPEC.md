# Seqera Integration

Manage saved Nextflow pipelines and workflow runs through the Seqera Platform API.

## Connection

Use a personal access token with Bearer authentication. The default API URL is
`https://api.cloud.seqera.io`; Enterprise deployments can supply their API URL in
the access-token authentication settings. Existing connections retain their
stored API URL as a compatibility fallback.

Call `get_current_user` to identify the authenticated user. Call
`list_organizations`, then `list_workspaces` to discover authorized workspace
IDs. Workspace-scoped tools accept an optional `workspaceId` override; omission
uses the connection default or personal context where the provider supports it.

## Tools

- Pipelines: list, inspect launch configuration, create, update, and delete.
- Runs: launch, list, inspect progress and metrics, read the current log page,
  list task pages, and cancel.
- Compute environments: list, inspect, set primary, and delete.
- Datasets: list, create, update, delete, and upload CSV or TSV versions.
- Credentials: list stored credential metadata.
- Pipeline secrets and labels: list, create, update, and delete. Secret names
  cannot be changed; create a replacement secret to use a different name.
- Organizations and workspaces: discover authorized resources.
- Existing pipeline actions: list, inspect, trigger, pause/resume, and delete.
- Participants: list users and teams for an organization workspace.

Pipeline updates preserve labels when `labelIds` is omitted. An empty array
removes all labels. Workflow listing supports provider search and pagination;
its legacy sorting inputs report an actionable error because the current API
has no corresponding sort parameters. `get_workflow` includes at most the first
100 tasks; use `list_workflow_tasks` for additional pages.

## Events

The `workflow_events` group exposes `workflow_submitted`, `workflow_succeeded`,
`workflow_failed`, and `workflow_cancelled`. Enable the desired trigger on a
connection with a token allowed to list runs. Set the optional default
workspace to watch that workspace, or omit it to watch the API personal
context. No Seqera action or webhook configuration is required.

The trigger starts at activation and checks the [workflow list](https://docs.seqera.io/platform-api/list-workflows)
every 15 minutes. Timestamped events have a two-minute settling delay.
Submission uses `submit`;
an omitted status is reported as `UNKNOWN`. Terminal events use the matching
terminal status and report `complete` when available, or the observation time
otherwise. Terminal changes that appear late can still be detected while the
run is visible in the submission lookback.

Each check reads up to 20 pages at up to 100 runs per page. Large scans resume in
later checks and advance the time window by up to one hour only after reaching
the end. Because the API uses offset pagination, changes to the result set can
delay delivery. Runs submitted more than seven days before the scanned window,
or no longer visible to the token, cannot be recovered. An already-terminal
run without a usable timestamp may establish a baseline on the first scan
instead of emitting an event. The event ID combines the workspace, workflow ID,
and event type.

Example success output: `{"workflowId":"run-1","workspaceId":"5","runName":"analysis","status":"SUCCEEDED","occurredAt":"2026-12-21T12:15:00Z","submittedAt":"2026-12-21T12:00:00Z","completedAt":"2026-12-21T12:15:00Z"}`.

## API references

- [Platform API and authentication](https://docs.seqera.io/platform-api/)
- [Current OpenAPI schema](https://cloud.seqera.io/openapi/seqera-api-latest.yml)
- [Pipelines](https://docs.seqera.io/platform-api/info/pipelines-info)
- [Datasets](https://docs.seqera.io/platform-api/info/datasets-info)
- [Users](https://docs.seqera.io/platform-api/info/users-info)
