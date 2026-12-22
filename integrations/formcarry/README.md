# <img src="logo.png" height="20"> Formcarry

Create and delete Formcarry forms, configure notification emails and redirects during creation, and retrieve submissions with filtering, sorting, and pagination. Submit named text fields to a form endpoint; submissions follow the form’s validation and spam protection rules and can trigger its configured notifications and integrations.

The tools use the legacy management API. File uploads and dashboard exports
are outside this integration’s tools.

Use Submission Created to monitor a selected form using the current API.
Keep the legacy key for tools and add a current Formcarry API key with
`forms:read` and `submissions:read` for the same team in the connection's
optional trigger-key field. No webhook configuration is required. See the
[submission API](https://formcarry.com/docs/api-reference/submissions/list-submissions)
and [output and delivery details](docs/SPEC.md#submission-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
