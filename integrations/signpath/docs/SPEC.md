# SignPath Specification

## Overview

SignPath is a code signing platform that provides secure, policy-driven signing of software artifacts (e.g., Authenticode, Java, macOS, Docker, Office macros) with HSM-backed key storage. It integrates with CI/CD systems to automate signing requests, enforce signing policies, verify build origin, and maintain audit trails. It is available as SaaS, self-hosted, or hybrid.

## Authentication

SignPath uses bearer authentication. You need to provide these values for every single API request.

**API Token (Bearer Token)**

- You need an API token to access the API, whether directly or through any connector.
- Tokens are generated in the SignPath UI under user profile settings. API tokens are only displayed when generated. Store them in a safe location. If an API token is lost, you need to regenerate it, potentially invalidating existing configurations using the previous token.
- Every request requires the `Authorization: Bearer <API_TOKEN>` header.
- Every API request is scoped to an **Organization ID**, which is included in the URL path (e.g., `https://app.signpath.io/API/v1/{OrganizationId}/...`).

**User types for API access:**

- CI user accounts are primarily used to integrate SignPath into your build automation. They can also be used for other automation tasks. You may need to consider adding roles to CI users for those. CI users can only authenticate with an API token.
- You can add an API token to your own user account for personal API access.

**Required inputs for authentication:**

- `API_TOKEN`: A bearer token generated per user or CI user account.
- `ORGANIZATION_ID`: Your SignPath organization identifier, included in all API URL paths. Find it on your organization page or signing policy API example.
- The API token, organization ID, and optional instance base URL are supplied together when authenticating. Previously stored organization and instance configuration remains supported for existing connections.

## Features

### Signing Request Submission

Submit artifacts for code signing via the REST API. You provide the project slug, signing policy slug, artifact configuration slug, the artifact file, and an optional description. Provide `artifactBase64` and `artifactFilename` for artifact signing. For immediate hash signing, set `isFastSigningRequest` to true and provide `hashSigningData`; the integration uses the current JSON `SignHash` endpoint and provides a downloadable signature result.

- Key parameters: `projectSlug`, `signingPolicySlug`, `artifactConfigurationSlug`, `artifact` (file), `description`, and user-defined `parameters.*` multipart fields. Hash signing uses a JSON request.
- Supports automatic handling of complex formats (e.g., EXEs in MSIs, macros in DOCMs, DLLs in ZIPs).

### Signing Request Status & Artifact Retrieval

Query the status of a signing request by its ID. The response includes status, project info, signing policy info, and links to download both unsigned and signed artifacts.

### Signing Request Resubmission

You can resubmit an existing signing request and specify a different signing policy. This is especially useful when you build a release candidate, and want to postpone the release decision until later. Origin verification is evaluated based on the original signing request's origin data. This ensures that the integrity of the signing request and artifact are preserved even when fully detached from the actual build process.

### Signing Request Approval & Denial

A release management or workflow system might be used to submit the re-signing request and/or provide the approval using SignPath REST APIs. Resubmission uses a JSON body on the current API. The API supports approve/deny operations on signing requests.

- You can specify that one or more approvals are required before a signing request is processed. This is typically used for release-signing.

### Project & Signing Policy Management

The REST API supports listing all projects as well as modifying projects, signing policies, and artifact configurations. Additional routes are available for (de)activating certificates, projects, signing policies and artifact configurations, and for the "delete private key" certificate operation.

- Signing policies declare the rules and permissions for signing with a specific certificate. A typical project has signing policies for test-signing and release-signing.

### Certificate Management

The API provides routes to retrieve certificate metadata and to directly download X.509 certificates or GPG public key files for a signing policy.

### Signing Policy Information (Crypto Provider)

You can retrieve information about a signing policy, including the X.509 certificate and RSA key parameters. If project and signing policy are not specified, the API returns all signing policies where the user identified by the API token is assigned as Submitter.

### User Information

The API includes an organization-scoped route for retrieving the current CI or interactive user (`/Users/Me`).

### Audit Log

An Audit Log REST API is available (in preview). SignPath maintains a full audit log for each signing request, but also for administrative changes (users, certificates, projects, signing policies and artifact configurations).

## Events

SignPath supports webhooks for signing request status changes.

### Signing Request Status Changes

Complete setup for your SignPath organization before saving or testing the URL.
Then a [project configurator](https://docs.signpath.io/projects#webhooks) sets
the URL and the generated `Authentication` value under Webhooks for each
watched project. Do not reuse the API token for delivery authentication.

The `signing_request_status` group provides `signing_request_completed`,
`signing_request_failed`, `signing_request_denied`, and `signing_request_canceled`.
For example:
`{"organizationId":"094f5736-6b8c-4ca7-9514-0933c8b928e2","signingRequestId":"b4596ce6-1b8d-4527-9cce-16b3e174fb3d","status":"Completed"}`.
Only documented final statuses are emitted. Event IDs combine organization,
request, and status; repeat deliveries of the same status deduplicate for 24
hours. SignPath retries failed webhook attempts up to five times and provides
no per-delivery ID, project ID, or timestamp in the notification. See
[Webhook notifications](https://docs.signpath.io/build-system-integration#webhook-notifications).

## API references

- [Current OpenAPI reference](https://app.signpath.io/Api/swagger/v1/swagger.json)
- [Build system integration and artifact API](https://docs.signpath.io/build-system-integration)
- [Hash signing and signing-policy details](https://docs.signpath.io/crypto-providers/rest-api)
- [API tokens and users](https://docs.signpath.io/users/)
