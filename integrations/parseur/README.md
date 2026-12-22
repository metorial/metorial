# <img src="logo.jpeg" height="20"> Parseur

Extract structured data from emails, PDFs, and other documents using AI-powered parsing. Submit email content or upload file bytes, create and copy mailboxes, and retrieve parsed data and processing logs. Inspect, copy, or delete existing templates, configure webhooks, and access mailbox schemas. Uploads and mailbox copies are asynchronous; list the resources afterward to check their status.

## Events

Connect a Parseur API key that can manage webhooks and read documents in the relevant mailboxes, then enable callbacks. Webhooks are created automatically for document processed, document processed (flattened), process failed, export failed, and table items processed. Table events use each configured table field; flattened events require a mailbox with a table field.

Each event includes its Parseur event name, mailbox ID, document reference, applicable table field ID, and the original JSON data. Retries reuse the ID for the same document, mailbox, event, and table field, so reprocessing can also be deduplicated. See the [event format and setup details](docs/SPEC.md#events) and the [Parseur webhook reference](https://developer.parseur.com/webhooks).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
