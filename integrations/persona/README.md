# Persona

Verify identities and manage compliance workflows for individuals and businesses. Create, retrieve, approve, decline, resume, tag, and redact inquiries. Generate one-time verification links and discover inquiry templates with a production API key. Manage accounts, retrieve verification results, create risk reports and transactions, manage manual review cases, maintain screening list items, and inspect events.

Your API key selects the production or sandbox environment. Inquiry template discovery requires a production API key. Case creation and assignment select Persona users by email address; transaction creation requires a transaction type ID beginning with `txntp_`.

## Events

`inquiry_completed`, `inquiry_approved`, and `inquiry_declined` report inquiry outcomes through a webhook that is managed automatically. The API key needs `webhook.read` and `webhook.write`.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
