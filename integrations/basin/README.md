# <img src="logo.png" height="20"> Basin

Manage Basin form endpoints, submissions, projects, domains, and outbound webhooks. Create and update form configuration, moderate submissions, inspect webhook delivery failures, and re-queue webhook deliveries. Requires a Basin Account API Key and a plan with REST API access. Form Studio field editing and Lead Agent rules remain in the Basin dashboard. This integration does not expose email template management.

## Events

Enable `submission_received` with a Basin Account API key and a signed
custom webhook configured in the Basin dashboard. Events contain the form
and submission IDs, creation time, and submitted fields. See the [event
specification](docs/SPEC.md#events) for setup and delivery limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
