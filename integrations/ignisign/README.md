# Ignisign

Create and publish electronic signature requests, manage signers and documents, and track signing progress. Use one-call signing to submit document files and signer email addresses together, or build a request through the draft workflow. Download original documents, signed proofs, and signature images, and apply corporate electronic seals using an M2M emitter.

Connect with a current API key beginning with `skv2_` from the IgniSign Console. The application and environment are identified automatically. Existing stored connections retain their legacy application configuration as a fallback.

## Events

Enable **Signature Request Closed** on an app-environment API key that can [list signature requests](https://ignisign.io/docs/ignisign-api/get-signature-requests-by-app-id-and-app-env). It polls every 15 minutes and reports the request ID, terminal status, and close time. It does not import history and supports environments with up to 20 list pages.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
