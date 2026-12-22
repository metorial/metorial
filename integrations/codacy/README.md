# <img src="logo.svg" height="20"> Codacy

Review repository, commit, pull request, and file analysis; search code quality and security findings; inspect coverage and quality thresholds; configure analysis tools; and discover their code patterns. List organizations, members, coding standards, and enabled branches. Search SBOM dependencies, inspect security findings and their remediation details, ignore or restore findings, manage DAST targets and scans, and create or revoke repository API tokens.

Connect with a Codacy account API token. For self-hosted Codacy, set the API base URL in the authentication settings. Select the Git provider and organization name in the connection configuration. `get_current_user` identifies the authenticated account, and `list_organizations` discovers available organizations.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Events

`security_finding_detected` polls the security findings of the configured organization every 15 minutes, newest detection first. The first poll emits nothing. Status changes to existing findings do not emit events.
