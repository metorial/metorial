# <img src="logo.svg" height="20"> Digicert

Manage certificate orders in DigiCert CertCentral: discover products, order and reissue certificates, check issuance and validation status, download certificate files, cancel pending orders, and request revocation. List and manage domains and organizations, submit validation requests, and process order approvals.

Connect with a CertCentral API key and select the US or Europe instance used by your account. Use `get_current_user` to identify the user and access roles assigned to the key, and `get_order_validation` to inspect domain and organization checks blocking issuance.

Public TLS certificate validity and multi-year coverage depend on the product and account settings. This integration targets the CertCentral Services API; DigiCert ONE, certificate deployment automation, network discovery, and report-generation APIs are outside its current tool surface.

Enable **Certificate Order Status Changed** to receive order IDs and their latest
observed status from the [CertCentral status change list](https://dev.digicert.com/certcentral-apis/services-api/orders/status-change-list.html).
Use a key with read access to the relevant orders. No webhook setup is required;
see [delivery limits](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
