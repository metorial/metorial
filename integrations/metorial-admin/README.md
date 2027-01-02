# <img src="logo.svg" height="20"> Metorial Admin

Metorial Admin exposes a controlled dynamic wrapper around Metorial dashboard instance API endpoints. It lists callable endpoints from Metorial introspection, lists instances available to the authenticated actor, reads authenticated account context and instance details, and calls validated dashboard instance endpoints with Metorial OAuth or API key authentication.

## Tools

### Admin tools

One tool per Metorial admin API operation, matching the `metorial-admin` command-line tool: instances, providers and deployments, custom providers, identities, sessions, Magic MCP, skills, files, stores, sandboxes, chat, callbacks, events, network access, monitoring, portals, consumers, integrations, API keys, and outposts. Tool keys follow the command path, such as `skills_files_list` or `sandbox_machines_exec`, and tools are grouped into categories by product area. Instance tools accept an optional `instance_id`; call `instance_list` to discover it.

### Upload File

Upload a base64-encoded file up to 5 MB to an instance and return the created file record.

### List Endpoints

List callable Metorial dashboard instance API endpoints from runtime introspection. Hidden, deprecated, confidential, and non-instance endpoints are excluded.

### List Instances

Deprecated in favor of `instance_list`. List Metorial instances visible to the authenticated actor without sending a `metorial-instance-id` header.

### Call Endpoint

Call a Metorial dashboard instance API endpoint that appears in List Endpoints. The endpoint is revalidated against current introspection before dispatch. JSON responses are returned inline, empty responses return status metadata, and non-JSON responses are prepared as downloadable files.

### Get Account Context

Read the credential type and its real organization, project, instance, actor, and user metadata from Metorial. Unavailable identities remain null; the credential is never returned.

### Get Instance

Deprecated in favor of `instance_get`. Read complete instance metadata by ID or slug discovered with List Instances.

Endpoint discovery optionally includes documented response schemas with `includeResponseSchema`, in addition to the existing query and body schema option.

## Connection settings

Connect with Metorial OAuth or a Metorial API key; no other settings are needed. Calls go to the API of the Metorial installation and region running the integration. To manage another installation, connect with an API key from it and set its API URL, such as `https://metorial.example.com/v1`. This works only on self-hosted installations: Metorial Cloud always uses its own API and ignores the API URL. All calls use the API version this integration was built against.

## Events

Session Error Recorded polls every 15 minutes for new session errors in every instance the connection can access. Organizations with many instances are covered over several checks. The first check emits nothing. No setup is required.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
