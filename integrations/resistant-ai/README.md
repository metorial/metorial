# <img src="logo.svg" height="20"> Resistant AI

Submit original PDF or image documents to Resistant Documents for fraud analysis,
retrieve complete results, and permanently delete submissions. Connect with the
client credentials and deployment cell provisioned by Resistant AI.

The original StackGo IdentityCheck verification, AML, and KYB tools remain
available for existing workflows with a separate legacy IdentityCheck API key.
IdentityCheck is a separate product; its credentials cannot be used for the
Resistant Documents tools. See the [capability and authentication guide](docs/SPEC.md).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

The Adaptive Decision Finished trigger receives signed webhooks from Resistant Documents. Resistant AI must enable webhooks for your account (this needs an agreement and may involve a fee) and configures the provided URL. Enter the signing secret in the webhook setup and in the optional Webhook Signing Secret field of the Resistant Documents connection. Fraud, quality and classification results are not sent by webhook.
