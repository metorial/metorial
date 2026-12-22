# Paperform

Manage Paperform forms, submissions, products, coupons, and spaces. Read individual field configurations, product details, and incomplete submissions. Send, copy, move, and cancel Papersign eSignature documents, and organize them into folders. API access depends on the account's Standard, Business, or Papersign plan. Product creation requires a product field key; when the form has exactly one product field, it is selected automatically.

## Events

Enable `submission_created` using your Paperform Standard API key and a
New Submission webhook with a private header configured in the form
editor. Events include the form, submission ID, UTC timestamp, and
answers. See the [event specification](docs/SPEC.md#events) for setup
and delivery limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
