# Docparser

Extract structured data from PDFs, Word documents, and image-based documents using OCR and pattern recognition. Import documents via base64 content or URL fetch, manage document parsers and model layouts, track document processing status, and retrieve parsed data as JSON or flat key/value pairs. Re-parse documents after rule changes and re-integrate results through webhooks. Filter and sort parsed results by date, processing status, processing queue inclusion, or remote ID.

## Events

Enable **Document Parsed** with an API key that can read the inbox and follow
the setup steps to configure its [Advanced Webhook](https://help.docparser.com/hc/en-us/articles/16254950012308-How-do-Advanced-Webhooks-work).
Each registration watches one inbox. Complete the registration before saving
or testing its URL in Docparser. Send one JSON request per document with the
required metadata and headers.
See the [event example and duplicate handling](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
