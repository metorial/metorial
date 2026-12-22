# Cursor

Launch and manage Cursor cloud agents, follow their individual runs, and retrieve downloadable files. The current Cloud Agents API supports connected GitHub, GitLab, Bitbucket Cloud, and Azure DevOps repositories, as well as no-repository tasks. The existing GitHub v0 tools remain available during Cursor's migration window.

Enterprise administrators can discover team members, track daily usage and spending, set user limits, remove members, and manage repository blocklists. The current member and spending tools return encoded user IDs; their older numeric-ID tools are deprecated.

Use a user or service-account key for cloud agents, or an Enterprise Admin key with `admin:*` permissions for team tools. Cloud agent runs can incur charges. Current v1 agent/run endpoints are public beta.

## Team audit events

Enterprise Team Admin API keys can watch [team audit logs](https://cursor.com/docs/account/teams/admin-api#get-audit-logs)
for authentication, membership, and API key activity. Example:
`{"id":"3b6d2c1e-5f8a-4a0b-9c7d-1e2f3a4b5c6d","teamId":12345,"timestamp":"2024-01-15T10:15:00.000Z","eventType":"login","success":true}`.
See the [supported audit events](docs/SPEC.md#team-audit-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
