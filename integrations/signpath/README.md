# <img src="logo.png" height="20"> SignPath

Submit artifact or hash signing requests, approve or deny requests, resubmit completed requests, poll progress, and download signed artifacts. Discover projects, signing policies, and certificate details; read paginated audit logs and inspect the authenticated CI or personal user.

Authenticate with an API token, the organization ID shown on your SignPath organization page, and the instance URL when using a self-hosted installation. Artifact submission accepts Base64-encoded file contents and a filename. Hash signing accepts structured hash data and produces a downloadable signature result.

Receive [final signing request statuses](https://docs.signpath.io/build-system-integration#webhook-notifications) for your organization by completing callback setup, then configuring the URL and dedicated authentication value under Webhooks in each SignPath project you want to monitor.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
