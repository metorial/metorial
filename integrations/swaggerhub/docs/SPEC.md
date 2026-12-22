# SwaggerHub integration

## Authentication and configuration

Use a personal SwaggerHub API key, sent directly as `Authorization: YOUR_API_KEY` to the Registry API. No OAuth scopes or token refresh are needed. The default Registry API URL is `https://api.swaggerhub.com`; an on-premise installation commonly uses `https://your-host/v1`. A default owner username or organization name is optional; resource tools accept an owner override.

The SaaS Registry API 1.4.0 is documented at [Registry API](https://api.swaggerhub.com/apis/swagger-hub/registry-api/1.4.0/swagger.json). On-premise users should consult the API definition bundled with their installed version.

## Supported workflows

- Search APIs and domains with pagination, visibility, publication state, owner, and text filters. Search properties retain values including owner, name, version, and publication state.
- Inspect definitions in JSON or YAML and list available API/domain versions. Existing definition output values remain available. API inspection forwards reference resolution and schema flattening for both formats.
- Download an API or domain definition as a YAML or JSON file with `download_definition`.
- Create/update definitions, delete definitions or versions, and update API default version, publication state, visibility, or name.
- Create a new API/domain version from an existing version with `clone_definition_version`.
- Read comments and replies, including provider IDs and authors.
- List, inspect, create, update, delete, and execute configured API integrations. List responses expose the provider ID and the integrationId alias used by subsequent actions. Integration updates retrieve sanitized configuration from the provider rather than return submitted credentials.
- List, inspect, create, update, delete, and add definitions to projects. Project IDs are project names; list projects to discover them. Supplied API/domain lists replace the corresponding list, while omitted fields are preserved during updates. The read/modify/write update is not atomic with concurrent provider edits.
- Retrieve standardization results under the existing run_standardization key. This reads the provider's results; it does not start an asynchronous scan.
- Retrieve API collaboration settings using the existing collaboration operation. This legacy route is retained for compatibility; it is not present in the current SaaS Registry API definition and was not live verified.

Projects and standardization require eligible organization plans. Integration types, permissions, and Registry API availability may vary by installation. This package does not provide SDK generation or organization membership administration.

## Events

Enable the callback and select the Swagger Studio owner username or organization slug. Use an API key with Owner or Designer permissions for the API versions you want to monitor. The Registry API catalog includes public APIs that the key cannot manage, so discovery is scoped to the selected owner. Registration automatically installs a JSON webhook for each eligible API version. Discovery checks at most 50 versions and ten catalog pages per scan. Use a public HTTPS receiver with a publicly trusted certificate for SaaS; on-premise installations must be able to reach it.

- `api_version_saved` handles `after_api_version_saved`.
- `api_version_published` handles `after_api_version_published`.

The output includes `deliveryId`, `owner`, `api`, `version`, `path`, `action`, and the complete `definition`. For example, `path: "/apis/username/petstore/1.1"` and `action: "after_api_version_saved"` identify a Petstore save. Swagger Studio authenticates using the configured HTTPS request header but supplies no message signature, timestamp, or event ID. Each accepted request gets its own ID so that distinct saves of identical content are not lost. Retries, if sent, can appear as separate deliveries.

When creating new versions, leave these callback integrations unchecked in the [Copy Integrations](https://support.smartbear.com/swagger/docs/studio/integrations/copy-integrations/) dialog. Discovery registers the new version separately; a copied webhook points to the old version's receiver and cannot deliver there. See the [provider webhook reference](https://support.smartbear.com/swagger/docs/studio/integrations/webhooks/).

[Renaming an API](https://support.smartbear.com/swagger/docs/studio/manage-apis/rename-apis/) changes its path without redirecting the old one, but keeps its configured integrations. Events can be missed until discovery registers the renamed API. The Registry API requires the current owner, API name, and version to look up an integration by ID; it does not resolve a moved integration by ID alone. After discovery installs the new callback, remove the old callback integration from the renamed version’s Integrations tab. Use the old integration’s payload URL to distinguish it from the new one.
