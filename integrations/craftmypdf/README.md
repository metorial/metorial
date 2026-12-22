# CraftMyPDF

Generate downloadable PDF documents and JPEG/PNG images from reusable templates and JSON data. Submit asynchronous PDF jobs with webhook callbacks, merge templates or existing PDFs, add text and watermarks, and fill PDF form fields. Manage templates and inspect their available versions. Create and deactivate embedded editor sessions. Retrieve account quota information, PDF metadata, and transaction history.

Connect an API key from the API Integration page and select the region where your account's files should be processed. Generated file URLs expire; synchronous file tools also provide a downloadable copy. Asynchronous generation delivers its result to the webhook URL you supply.

See the [official API reference](https://craftmypdf.com/docs/) for provider limits and supported options.

## Events

Enable `pdf_generated`, `pdf_webhook_delivery_failed`, or `pdf_transaction_error` on the existing API-key connection. These events check [transaction history](https://support.craftmypdf.com/async-pdf-generation-retries-failures-monitoring) every 15 minutes; no callback URL is required. Polling is best effort over the last hour and five pages. Events report status and transaction reference, never a download URL.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
