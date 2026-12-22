# eSignatures.io

Create and send contracts from templates, save drafts for review, and send drafts when ready. Manage signers, signing order, email/SMS delivery, and multi-factor checks. Customize placeholder values, branding, email messages, labels, and metadata.

Create templates from Markdown and read or edit contract and template content with precise find-and-replace operations, including dry-run previews. Manage template copies and collaborators. Retrieve contract status, signer values, signing URLs, and a downloadable signed PDF when available.

PDF preview generation is asynchronous: the provider delivers its PDF URL through a configured webhook. Avoid frequent contract polling. Contract queries may return reduced information after two weeks.

## Contract events

Set up the manual webhook with the account's Secret Token, then save the
provided URL in the eSignatures.io API dashboard. Enable contract sent,
signed, or withdrawn events, or signer viewed, signed, or declined events.
See the [event output and delivery limits](docs/SPEC.md#contract-events) and
the [provider webhook reference](https://esignatures.com/docs/api#webhooks).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
