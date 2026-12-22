# Plasmic Specification

## Authentication

Project APIs authenticate with `x-plasmic-api-project-tokens: PROJECT_ID:TOKEN`. The public token is available in the project's Code panel; the secret token required for project writes is limited to enterprise customers.

CMS APIs authenticate with `x-plasmic-api-cms-tokens: CMS_ID:TOKEN`. The CMS Settings tab provides the database ID, public token, and secret token. Public tokens support published reads; secret tokens enable writes and draft reads. Project and CMS credentials can be connected independently, and write operations do not require a separate public token. Credentials must include a matching resource ID and at least one token.

These are resource-scoped credentials. No user-profile endpoint suitable for these credentials is documented in the public APIs covered here.

## Tools

- `list_cms_models`: Retrieve the connected database's model identifiers, names, and field schemas. Pass each model's `identifier`, rather than its internal table ID, as `modelId` in content tools.
- `get_cms_item`: Retrieve the first entry matching a field filter, or null. Prefer a unique field such as a slug. `_id` targets the system row ID only when the model has no user-defined `_id` field.
- `query_cms_items` and `count_cms_items`: Read model content or count matches. Filters use Plasmic's JSON `where` syntax. Query `order` accepts a field identifier, with optional `orderDirection` (`asc` or `desc`). Draft reads require a secret token.
- `create_cms_item` and `create_cms_items`: Create one entry or a batch using field values and optional human-readable identifiers. The provider receives a `rows` array; returned entries include row IDs. `publish` optionally publishes the created entries immediately.
- `update_cms_item`, `delete_cms_item`, and `publish_cms_item`: Mutate an entry at `/cms/rows/{rowId}`. Existing `modelId` inputs remain available for compatibility, but the provider addresses the entry by row ID. Updates accept optional identifiers and can publish immediately.
- `render_component`: Return the `html` string from the Render API's JSON response. Supports preview, published, and versioned requests, props, variants, and hydration. Versioned requests require a version; `maxAge` requires `prepass`. Custom application code components are unavailable in server rendering.
- `get_project_model`: Read the project's model. The Model API is experimental and may change.
- `update_project`: Upsert component bodies and design tokens through the enterprise Write API. Component `uuid` maps to `byUuid`, `tplTree` maps to the provider's `body`, and `components` maps to `updateComponents`. An explicit UUID is authoritative: only that UUID and the body are sent for its update, without competing name/path selectors. `tplTree` uses Write API element objects, such as `{ "type": "text", "value": "Hello" }`, rather than Model API TplNodes. A path defines a page when creating/upserting without a UUID. Token types use Color, Spacing, Opacity, LineHeight, FontFamily, FontSize, or BoxShadow; lowercase names with hyphens are normalized.

## Events

Enable `version_published` in the `published_versions` group with the project
ID and public or secret project token connected. No webhook setup is needed.
The poll uses the read-only request behind
[`plasmic info --json`](https://docs.plasmic.app/learn/cicd-examples/).
The [CLI issues `POST /api/v1/projects/{id}/code/meta`](https://github.com/plasmicapp/plasmic/blob/master/packages/cli/src/api.ts)
and the [metadata handler](https://github.com/plasmicapp/plasmic/blob/master/platform/wab/src/wab/server/routes/projects.ts)
returns the main branch's published versions. Studio's
[webhook action](https://docs.plasmic.app/learn/webhooks/) also runs for
deployments that do not save a new version, so it is not the event source.

The `project.version_published` output contains the project ID, name, release
version and publication time. The event ID combines project ID, version,
and publication time. For example:

```json
{
  "projectId": "PROJECTID",
  "projectName": "My Project Name",
  "version": "0.0.2",
  "publishedAt": "2023-07-11T23:29:43.362Z"
}
```

The first successful check records existing releases without emitting them.
Subsequent checks read one complete, unpaginated snapshot every 15 minutes.
Only the 500 newest releases are compared, and the check fails without
changing its baseline if the snapshot exceeds 1 MiB. A release must remain visible long enough to be read.
Draft edits, other branches, CMS publishing, and deploy-only actions are not
covered. User emails and credentials are excluded from events and checkpoints.
The group requires a callback runtime that preserves polling checkpoints.
Delivery was not verified against a live callback environment.

## Provider references

- [CMS API reference](https://docs.plasmic.app/learn/plasmic-cms-api-reference/)
- [Render API](https://docs.plasmic.app/learn/render-api/)
- [Model API](https://docs.plasmic.app/learn/model-quickstart/)
- [Write API](https://docs.plasmic.app/learn/write-api/)
- [Official CMS SDK source](https://github.com/plasmicapp/plasmic/blob/master/plasmicpkgs/plasmic-cms/src/api.ts), including ordering and model discovery
- [Official loader source](https://github.com/plasmicapp/plasmic/blob/master/platform/wab/src/wab/server/routes/loader.ts), including versioned rendering/model routes
