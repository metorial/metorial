# <img src="logo.png" height="20"> Getform

Submit structured form data and retrieve or search submissions from Getform, now Forminit. Supports sender and tracking properties, field blocks, multi-choice select and checkbox values, pagination, timezone formatting, and optional file metadata. Use a Forminit API key with the default v2 connection, or select v1 for legacy token-authenticated retrieval. Protected form submission requires a Forminit API key.

Retrieved submissions expose the provider's identifier as `id`. The legacy numeric `submissionId` is returned only when the provider supplies a numeric identifier. File uploads and form administration are not exposed by these tools.

Official API references: [submit form](https://forminit.com/docs/submit-form-api/), [list submissions](https://forminit.com/docs/list-submissions-api/), and [form blocks](https://forminit.com/docs/form-blocks/).

Use Form Submitted with the default Forminit connection to receive new
submissions from a configured **Send webhook** workflow step. Enter the step's
signing secret in the connection and the webhook setup, then test and publish
the step. See [Forminit webhooks](https://forminit.com/docs/webhooks/) and
[output and setup details](docs/SPEC.md#form-submission-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
