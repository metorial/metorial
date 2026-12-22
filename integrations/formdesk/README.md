# <img src="logo.svg" height="20"> Formdesk

Manage Formdesk forms, submissions, visitors, and uploaded files. Discover forms and field identifiers, filter results, add or update string field values, and mark submissions as processed for synchronization. Download uploaded files, export result files, and generate completed-form PDFs. Manage visitor accounts, retrieve visitor profiles and submission history, generate sign-on URLs, and pre-fill forms using parking tickets.

Connect with an API key and the account folder name. The connection discovers the correct Formdesk server. API credits and account permissions apply.

The legacy visitor credential-validation endpoint is retained but is not described in the current REST documentation. Legacy export formats `dbase` and `foxpro`, PDF paper size `Legal`, and filename-based file lookup are also not established by the current documentation. Prefer documented formats, paper sizes, and file IDs from `list_files`.

Use Form Submitted to receive result IDs from a form configured to send
webhooks. This requires the Formdesk Webhooks module and a manual form setup.
Include the account folder (`[_fd_Domain]`), form name (`[_fd_Form]`), and
result ID (`[_fd_id]`) in the webhook's field mapping.
See the [Formdesk webhook guide](https://formdesk.com/en/features/webhooks-to-other-apps/)
and [output and setup details](docs/SPEC.md#form-submission-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
