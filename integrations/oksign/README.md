# <img src="logo.png" height="20"> Oksign

Upload PDF or Word documents, define signature and form fields, and collect legally binding electronic signatures via eID, itsme, SMS, Smart-ID, or pen/scribble. Configure signer workflows with ordered email/SMS notifications and reminders. Bundle multiple documents into briefcases for single-link signing. Embed signing flows (SignExpress) or document editors (EditorExpress) into external applications. Manage contacts, download source or signed PDFs, list signing events by time range, retrieve document metadata and downloadable audit trails, and monitor account credits and storage. Supports simple, advanced, and qualified electronic signatures compliant with EU eIDAS regulation.

## Events

Enable **Document Signed** with the same account number and organizational API token used to upload the documents. It checks [OKSign signing activity](https://oksign.be/public/api/#documents_signed) every 15 minutes and reports the document IDs, signing time, and signature counts. A document can emit more than once as different signatures are applied. It starts from the first check and does not change your callback URLs.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
