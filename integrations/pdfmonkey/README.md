# Pdfmonkey

Generate PDF documents and images from HTML/CSS templates populated with dynamic JSON data. Create, update, and delete templates with configurable page layouts, output types, PDF engines, folders, and automatic deletion TTL. Generate documents synchronously or asynchronously, retrieve fresh download and public share links, and check account quota.

## Document generation triggers

Enable **Document Generated**, **Document Generation Failed**, or both. Add the provided HTTPS endpoint in **Webhooks** for the target PDFMonkey workspace, subscribing to `documents.generation.success` and/or `documents.generation.failure`. Copy the workspace ID from **Settings** and enter it with the endpoint Signing Secret to finish setup before testing. Use an API secret key with access to that workspace. Remove the endpoint in PDFMonkey when it is no longer needed.

A failure returns fields such as `{"documentId":"a5e86d72-f5b7-43d4-a04e-8b7e08e6741c","status":"failure","failureCause":"Generation failed"}`. The event ID combines the workspace ID with the Svix message ID; retries reuse it. Download URLs, when present, expire after one hour. Quota warnings and deliveries made before setup finishes are not captured.

See the [PDFMonkey webhook guide](https://pdfmonkey.io/docs/generating-documents/webhooks/) for workspace-wide and channel-filtered setups.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
