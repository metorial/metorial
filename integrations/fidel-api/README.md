# <img src="logo.png" height="20"> Fidel API

Link payment cards to programs and monitor transactions in real-time across Visa, Mastercard, and American Express networks. Manage programs, brands, and locations for card-linked loyalty and rewards schemes. Enroll cards via API or SDKs, track authorization, clearing, and refund transaction events via webhooks. Create and manage card-linked offers with configurable cashback or discount rewards. Configure webhooks for transaction, card, brand, location, and program status events.

Use a secret API key for management operations. Card enrollment additionally needs an SDK/public key configured on the connection and explicit cardholder consent; direct live enrollment requires PCI compliance. Test and live data are selected by the keys.

The integration also supports card metadata updates, offer activation and location checks, and missing transaction investigations. See [the integration reference](docs/SPEC.md) for supported operations and pagination.

## Events

Card transaction and card linked triggers for your programs. Webhooks are set up automatically.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
