# Feathery

Create, manage, and collect submissions for forms and data intake workflows. Build forms from templates, track user submissions, and export them as PDFs. Inspect AI document extraction runs. Fill and sign document templates (PDF, DOCX, XLSX) with field values and route them for e-signatures. Manage users and their form session progress. Create white-label workspaces with custom branding and feature limits. Inspect the authorized team and invite members with role-based permissions. Delete generated document envelopes. Access logs for API errors, emails, and integrations.

## Events

Select a form ID to enable `completed_submission_observed` with your
environment-specific API key. Events include the Feathery user, last
submission time, and field values. This is best-effort 15-minute polling
with a one-hour window. See the [event specification](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

Connect with an environment-specific admin API key and the region hosting the account. Document Intelligence requires that account feature; workspace management requires white-label access. Submission listing exposes continuation URLs, and PDF exports and generated documents are available for download.
