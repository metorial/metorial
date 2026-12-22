# <img src="logo.png" height="20"> Eversign

Send and manage electronic signature documents with Eversign, now Xodo Sign. Create documents from files or existing templates, configure signing order and embedded signing, send reminders, reassign signers, and download original or final PDFs. Prepare bulk CSV structures, create and discover bulk jobs, and retrieve document audit history. Sandbox mode supports testing.

Use `list_businesses` to discover a business ID, then pass `businessId` to document, template, and bulk tools. API keys and OAuth are supported; OAuth can access documents created through the connected app. Existing OAuth connections created before version 0.3.0 need to reconnect to enable the corrected Bearer authentication.

## Document events

`any_document_completed` and `any_document_declined` cover every document in the account. Add the webhook URL on the Xodo Sign Developer page.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
