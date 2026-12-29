# <img src="logo.png" height="20"> DocuPost

Send letters from a PDF URL or HTML, send postcards from front/back images, and request account balance information. Sending physical mail can incur charges. An API response does not establish successful printing or delivery; inspect the DocuPost dashboard after submission and before retrying an uncertain request.

Authenticate with an API token from the Developer page. The existing balance endpoint remains available for compatibility, although it is not described in the current public API guide. Manage funding, mail tracking, cancellation, addresses, and exports in the dashboard.

See the [API guide](https://help.docupost.com/developer-documentation/send-letter-api) and [integration reference](docs/SPEC.md) for supported inputs and limitations.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

**Letter Status Changed** polls every 15 minutes for processing and delivery status changes on letters created in the last 30 days (up to 5,000 letters). DocuPost [lists only submitted letters](https://api.docupost.com/openapi.yaml), so letters that are still queued, or that fail before submission, do not trigger. Postcards and checks are not covered because DocuPost offers no list endpoint for them.
