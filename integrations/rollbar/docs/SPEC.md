# Rollbar API coverage

The integration uses the current Rollbar REST API at `https://api.rollbar.com/api/1` with the `X-Rollbar-Access-Token` header. Project tokens authorize one project; account tokens select projects using the optional `projectId` input. Read tools need `read`, management writes need `write`, and occurrence/deploy reporting needs a separate project `post_server_item` token. Account/project credentials do not have a documented current-user identity endpoint.

Supported workflows:

- List/search items; get by ID, project counter or ingestion UUID; update status, title, severity and assignment.
- Report message occurrences, list/read occurrences, and request asynchronous permanent deletion.
- Report, list and retrieve deploys.
- List/create/get/delete projects and teams; manage team users, invitations and project associations; list account users.
- Create encrypted project tokens, list public identifiers, update rate limits and delete selected tokens.
- Start RQL queries, list project jobs, inspect job states, retrieve results and cancel pending jobs.
- Retrieve top-active, occurrence-count and daily activated-count reports; list environments and inspect versions/items.
- Create/list/read/update/delete notification rules and service links.

All previous tool keys, input number types and optional fields are retained. The archived item status remains accepted for compatibility, while the current item-update reference guarantees only active/resolved/muted. Notification creation sends arrays; individual operations use singular `rule` routes. Service-link partial updates read the existing link and send a full PUT replacement. Encrypted token secrets may be absent from list/update responses; their public identifiers cannot authenticate API calls.

Version details require an environment name from `list_environments`. Version item lists also require an explicit event: `new`, `repeated`, `reactivated` or `resolved`. These inputs remain optional in the schema for compatibility and are validated when needed. RQL job listing makes jobId/status optional in that tool's output; get/results/cancel retain their existing values.

Ingestion acceptance is asynchronous; numeric occurrence IDs become available after indexing. Permanent occurrence deletion can take minutes and does not update item counts or refund quota. Deploy history has no documented per-deploy deletion endpoint. RQL requires Analyze entitlement; completed queries/results are retained for seven days, while historical job records remain. Symbol upload, session replay, and person-data deletion are outside the implemented surface.

## Project events

The `project_events` source creates per-project webhook rules for `new_item`
(`item_created`) and `deploy` (`deploy_recorded`). Connect an account token
with `read` and `write`; personal tokens also need collaborator access to the
project. Project-only tokens cannot discover project identity. Enable the
project's Webhook channel first; activation does not change its default URL
or any unrelated rules. Discovery checks whether the connection can list webhook
rules for each project it can see. It skips projects that deny access and probes
at most 50 projects per discovery pass, in ascending project ID order. Projects
beyond that limit are not discovered; a partial pass does not remove existing
subscriptions. Creating rules still requires write access.

New items expose project ID, item ID, project counter, title, environment
and link. Deployments expose project ID, deploy ID, revision, environment and
start/finish times in Unix seconds. For example, deploy `187585` in project
`90` maps to `deploy.recorded` with ID `90:deploy:187585`. These resource IDs
are reused on retries; callbacks can receive late duplicates after the
deduplication window. Rollbar expects a response within three seconds and may
retry up to ten times or disable failing rules. The query token is a secret;
Rollbar does not sign payloads or include a signed replay timestamp.
Notification rule tools mark this secret as redacted and reject attempts to save
a URL containing that marker; manage those rules through the event subscription.

See [webhook payloads, security and retries](https://docs.rollbar.com/docs/webhooks),
[rule listing and collaborator permissions](https://docs.rollbar.com/reference/get_api-1-notifications-webhook-rules),
[rule creation](https://docs.rollbar.com/reference/post_api-1-notifications-webhook-rules),
and [rule deletion](https://docs.rollbar.com/reference/delete_api-1-notifications-webhook-rule-rule-id).

Authoritative sources: [REST overview](https://docs.rollbar.com/reference/getting-started-1), [endpoint index](https://docs.rollbar.com/llms.txt), [RQL](https://docs.rollbar.com/docs/rql), and [project token configuration](https://docs.rollbar.com/docs/project-configurations).
