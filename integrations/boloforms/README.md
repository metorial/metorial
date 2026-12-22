# <img src="logo.png" height="20"> Boloforms

Send PDF and form templates for electronic signature and retrieve submitted form answers or PDF template respondent details. List single-signature PDFs and PDF templates, filter by status, dates, and archive state, send signing reminders, and void in-progress documents.

Document listing requires the workspace UUID associated with the API key. PDF template sends require each recipient's exact, unique template role title. Use the returned `createdDocumentId` as `responseId` for reminder and void operations on a PDF template.

To receive `form_response_submitted` events, select a form ID and use an API key
that can read its [form responses](https://bolosign-developer-docs.readme.io/reference/getformresponses).
Delivery is best-effort polling; each event includes the form ID, response ID,
submission time, and answers. See [events](docs/SPEC.md#events) for scan limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
