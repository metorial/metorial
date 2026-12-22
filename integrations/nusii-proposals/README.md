# Nusii Proposals

Create, send, track, and manage business proposals for freelancers and agencies. Manage clients with contact details, preferred currency, and locale settings. Build proposals from reusable templates with text and cost sections, including line items with fixed, recurring, or per-unit pricing. Send proposals to multiple recipients with configurable subject, message, CC/BCC, and signer eligibility. Track proposal activity including client views, PDF downloads, email opens, acceptances, and rejections. Filter proposals by status (draft, pending, accepted, rejected, clarification). Manage sections and line items within proposals and templates. Search clients and proposals, retrieve individual templates, and discover sender/preparer IDs through paginated account users. Retrieve account information and available themes.

See the [API capability guide](docs/SPEC.md) for authentication, pagination, and compatibility details.

## Events

Reports proposals that are sent, viewed, accepted, or rejected. The webhook is created and removed automatically; Nusii allows up to 20 webhooks per account and does not retry failed deliveries. Deliveries are authenticated by a private receiver URL because Nusii does not sign them.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
